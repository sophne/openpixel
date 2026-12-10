-- Sharing (0006_sharing.sql) under row-level security, and the rule that a team always keeps an admin.
--
-- Who sees a document now: its owner, its team's members, people with a grant on it (they opened its share link
-- while signed in), and a signed-out visitor holding its share link (app.link_id set by the request, after the
-- server checked the link's secret). Grants and links carry a copy of their document's space (team_id / owner_id),
-- so their own policies never read `document`, whose policy reads them: no policy loops back on itself.

-- Does the actor hold a grant on this document (with one of these roles)?
CREATE OR REPLACE FUNCTION app_has_grant(doc uuid, roles text[] DEFAULT ARRAY['editor', 'viewer']) RETURNS boolean
  LANGUAGE sql STABLE PARALLEL SAFE SECURITY INVOKER
  AS $$ SELECT EXISTS (SELECT 1 FROM document_grant g WHERE g.document_id = doc AND g.user_id = app_actor_id() AND g.role = ANY (roles)) $$;
--> statement-breakpoint
-- The document the request's share link opens (null without one).
CREATE OR REPLACE FUNCTION app_link_document() RETURNS uuid
  LANGUAGE sql STABLE PARALLEL SAFE SECURITY INVOKER
  AS $$ SELECT l.document_id FROM share_link l WHERE l.id = app_link_id() $$;
--> statement-breakpoint
-- Does the actor run this space's files: their own files, or a team where they are an admin or editor?
CREATE OR REPLACE FUNCTION app_manages_space(owner uuid, team uuid) RETURNS boolean
  LANGUAGE sql STABLE PARALLEL SAFE SECURITY INVOKER
  AS $$ SELECT coalesce(owner = app_actor_id(), false) OR app_is_member(team, ARRAY['admin', 'editor']) $$;
--> statement-breakpoint
-- Does the actor edit a file of this space as a guest (an editor's grant)? Their saves change the space's usage.
CREATE OR REPLACE FUNCTION app_edits_shared_in(owner uuid, team uuid) RETURNS boolean
  LANGUAGE sql STABLE PARALLEL SAFE SECURITY INVOKER
  AS $$ SELECT EXISTS (SELECT 1 FROM document_grant g WHERE g.user_id = app_actor_id() AND g.role = 'editor'
          AND (g.owner_id = owner OR g.team_id = team)) $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app_can_write_document(doc uuid) RETURNS boolean
  LANGUAGE sql STABLE PARALLEL SAFE SECURITY INVOKER
  AS $$ SELECT EXISTS (SELECT 1 FROM document d WHERE d.id = doc
          AND (d.owner_id = app_actor_id() OR app_is_member(d.team_id, ARRAY['admin', 'editor']) OR app_has_grant(d.id, ARRAY['editor']))) $$;
--> statement-breakpoint
DROP POLICY document_read ON document;
--> statement-breakpoint
CREATE POLICY document_read ON document FOR SELECT
  USING (owner_id = app_actor_id() OR app_is_member(team_id) OR app_has_grant(id) OR id = app_link_document());
--> statement-breakpoint
DROP POLICY document_update ON document;
--> statement-breakpoint
CREATE POLICY document_update ON document FOR UPDATE
  USING (owner_id = app_actor_id() OR app_is_member(team_id, ARRAY['admin', 'editor']) OR app_has_grant(id, ARRAY['editor']))
  WITH CHECK (owner_id = app_actor_id() OR app_is_member(team_id, ARRAY['admin', 'editor']) OR app_has_grant(id, ARRAY['editor']));
--> statement-breakpoint
-- A guest editor may save a document's content, never move it: only someone who runs its space changes the space
-- (the policy above can't compare old and new rows). The document's grants and link follow it when it moves.
CREATE OR REPLACE FUNCTION app_document_space_guard() RETURNS trigger
  LANGUAGE plpgsql SECURITY INVOKER
  AS $$
BEGIN
  IF (NEW.team_id IS DISTINCT FROM OLD.team_id OR NEW.owner_id IS DISTINCT FROM OLD.owner_id) THEN
    IF app_actor_id() IS NOT NULL AND NOT app_manages_space(OLD.owner_id, OLD.team_id) THEN
      RAISE EXCEPTION 'only someone who runs a file''s space may move it' USING ERRCODE = '42501';
    END IF;
    UPDATE document_grant SET team_id = NEW.team_id, owner_id = NEW.owner_id WHERE document_id = NEW.id;
    UPDATE share_link SET team_id = NEW.team_id, owner_id = NEW.owner_id WHERE document_id = NEW.id;
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER document_space_guard BEFORE UPDATE OF team_id, owner_id ON document
  FOR EACH ROW EXECUTE FUNCTION app_document_space_guard();
--> statement-breakpoint
DROP POLICY storage_usage_own ON storage_usage;
--> statement-breakpoint
CREATE POLICY storage_usage_own ON storage_usage FOR ALL
  USING (owner_id = app_actor_id() OR app_is_member(team_id) OR app_edits_shared_in(owner_id, team_id))
  WITH CHECK (owner_id = app_actor_id() OR app_is_member(team_id) OR app_edits_shared_in(owner_id, team_id));
--> statement-breakpoint
-- A grant's and a link's space always comes from their document, never from what the request wrote.
CREATE OR REPLACE FUNCTION app_sharing_space() RETURNS trigger
  LANGUAGE plpgsql SECURITY INVOKER
  AS $$
BEGIN
  SELECT d.team_id, d.owner_id INTO NEW.team_id, NEW.owner_id FROM document d WHERE d.id = NEW.document_id;
  IF NOT FOUND THEN
    NEW.team_id := NULL;
    NEW.owner_id := NULL;
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER document_grant_space BEFORE INSERT ON document_grant FOR EACH ROW EXECUTE FUNCTION app_sharing_space();
--> statement-breakpoint
CREATE TRIGGER share_link_space BEFORE INSERT ON share_link FOR EACH ROW EXECUTE FUNCTION app_sharing_space();
--> statement-breakpoint
ALTER TABLE document_grant ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE document_grant FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY document_grant_read ON document_grant FOR SELECT
  USING (user_id = app_actor_id() OR app_manages_space(owner_id, team_id));
--> statement-breakpoint
-- Only for yourself, and only with the document's link in hand (the server checked its secret first).
CREATE POLICY document_grant_insert ON document_grant FOR INSERT
  WITH CHECK (user_id = app_actor_id() AND document_id = app_link_document());
--> statement-breakpoint
CREATE POLICY document_grant_update ON document_grant FOR UPDATE
  USING (app_manages_space(owner_id, team_id)) WITH CHECK (app_manages_space(owner_id, team_id));
--> statement-breakpoint
-- Removed by whoever runs the space, or by the guest themselves ("remove from Shared with you").
CREATE POLICY document_grant_delete ON document_grant FOR DELETE
  USING (user_id = app_actor_id() OR app_manages_space(owner_id, team_id));
--> statement-breakpoint
ALTER TABLE share_link ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE share_link FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY share_link_read ON share_link FOR SELECT
  USING (app_manages_space(owner_id, team_id) OR id = app_link_id());
--> statement-breakpoint
CREATE POLICY share_link_insert ON share_link FOR INSERT WITH CHECK (app_manages_space(owner_id, team_id));
--> statement-breakpoint
CREATE POLICY share_link_update ON share_link FOR UPDATE
  USING (app_manages_space(owner_id, team_id)) WITH CHECK (app_manages_space(owner_id, team_id));
--> statement-breakpoint
CREATE POLICY share_link_delete ON share_link FOR DELETE USING (app_manages_space(owner_id, team_id));
--> statement-breakpoint
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['document_grant', 'share_link'] LOOP
    EXECUTE format('CREATE POLICY %I ON %I TO %I USING (true) WITH CHECK (true)', t || '_maintenance', t, current_user);
  END LOOP;
END $$;
--> statement-breakpoint
-- Someone holding a link but not (yet) allowed to see it: the server looks the link up by its document to compare
-- the secret's hash in constant time. Answers nothing for a document without a link.
CREATE OR REPLACE FUNCTION app_find_link(doc uuid) RETURNS TABLE (id uuid, role text, secret_hash text)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
  AS $$ SELECT l.id, l.role, l.secret_hash FROM share_link l WHERE l.document_id = doc $$;
--> statement-breakpoint
-- A team always keeps an admin: checked when the transaction commits, so a transfer (make someone admin, then step
-- down) works in either order. Deleting the team removes its members too, and then there is nothing to check.
CREATE OR REPLACE FUNCTION app_team_keeps_admin() RETURNS trigger
  LANGUAGE plpgsql SECURITY INVOKER
  AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM organization o WHERE o.id = OLD.organization_id)
     AND NOT EXISTS (SELECT 1 FROM member m WHERE m.organization_id = OLD.organization_id AND m.role = 'admin') THEN
    RAISE EXCEPTION 'a team must keep an admin' USING ERRCODE = '23514', CONSTRAINT = 'team_keeps_admin';
  END IF;
  RETURN NULL;
END $$;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER member_team_keeps_admin AFTER UPDATE OR DELETE ON member
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION app_team_keeps_admin();
