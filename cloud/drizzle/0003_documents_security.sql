-- Row-level security on the tables that hold people's files: the second wall behind the repositories' WHERE clauses.
-- A document belongs to one space: its owner's own files, or a team's. The request's actor (app.actor_id, set per
-- transaction) sees what is in their own space and in their teams' spaces, and writes where their role allows. With
-- no actor set every policy matches nothing.
--
-- FORCE applies the policies to the table owner too. The owner (the migration login) gets one policy of its own,
-- used only by the SECURITY DEFINER maintenance functions at the end, which the cleanup worker calls: they reach
-- across spaces, but each does one narrow thing.

-- Can the actor change this document (its owner, or a team admin or editor)? The read policy of `document` still
-- applies inside, so a document the actor can't see is never writable.
CREATE OR REPLACE FUNCTION app_can_write_document(doc uuid) RETURNS boolean
  LANGUAGE sql STABLE PARALLEL SAFE SECURITY INVOKER
  AS $$ SELECT EXISTS (SELECT 1 FROM document d WHERE d.id = doc
          AND (d.owner_id = app_actor_id() OR app_is_member(d.team_id, ARRAY['admin', 'editor']))) $$;
--> statement-breakpoint
ALTER TABLE document ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE document FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY document_read ON document FOR SELECT
  USING (owner_id = app_actor_id() OR app_is_member(team_id));
--> statement-breakpoint
CREATE POLICY document_insert ON document FOR INSERT
  WITH CHECK (owner_id = app_actor_id() OR app_is_member(team_id, ARRAY['admin', 'editor']));
--> statement-breakpoint
CREATE POLICY document_update ON document FOR UPDATE
  USING (owner_id = app_actor_id() OR app_is_member(team_id, ARRAY['admin', 'editor']))
  WITH CHECK (owner_id = app_actor_id() OR app_is_member(team_id, ARRAY['admin', 'editor']));
--> statement-breakpoint
CREATE POLICY document_delete ON document FOR DELETE
  USING (owner_id = app_actor_id() OR app_is_member(team_id, ARRAY['admin']));
--> statement-breakpoint
ALTER TABLE revision ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE revision FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY revision_read ON revision FOR SELECT
  USING (EXISTS (SELECT 1 FROM document d WHERE d.id = document_id));
--> statement-breakpoint
CREATE POLICY revision_insert ON revision FOR INSERT WITH CHECK (app_can_write_document(document_id));
--> statement-breakpoint
CREATE POLICY revision_delete ON revision FOR DELETE USING (app_can_write_document(document_id));
--> statement-breakpoint
ALTER TABLE version ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE version FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY version_read ON version FOR SELECT
  USING (EXISTS (SELECT 1 FROM document d WHERE d.id = document_id));
--> statement-breakpoint
CREATE POLICY version_insert ON version FOR INSERT WITH CHECK (app_can_write_document(document_id));
--> statement-breakpoint
CREATE POLICY version_delete ON version FOR DELETE USING (app_can_write_document(document_id));
--> statement-breakpoint
ALTER TABLE storage_usage ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE storage_usage FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY storage_usage_own ON storage_usage FOR ALL
  USING (owner_id = app_actor_id() OR app_is_member(team_id))
  WITH CHECK (owner_id = app_actor_id() OR app_is_member(team_id));
--> statement-breakpoint
-- The audit log: anyone may add their own entries; a team's admins read the team's. Updates and deletes are revoked
-- from the app role by `openpixel-cloud migrate` (after its grants), so entries can't be rewritten.
ALTER TABLE audit_event ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE audit_event FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY audit_event_insert ON audit_event FOR INSERT WITH CHECK (actor_id = app_actor_id());
--> statement-breakpoint
CREATE POLICY audit_event_read ON audit_event FOR SELECT
  USING (actor_id = app_actor_id() OR app_is_member(team_id, ARRAY['admin']));
--> statement-breakpoint
-- The owner's own policies, for the maintenance functions below (it never serves requests).
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['document', 'revision', 'version', 'storage_usage', 'audit_event'] LOOP
    EXECUTE format('CREATE POLICY %I ON %I TO %I USING (true) WITH CHECK (true)', t || '_maintenance', t, current_user);
  END LOOP;
END $$;
--> statement-breakpoint
-- Deletes documents that have been in the trash longer than `days` (at least 1), at most `max` at a time: their
-- revisions and versions go with them, their space's usage goes down, their stored objects are queued in
-- storage_garbage and an audit entry records each. Returns the purged ids.
CREATE OR REPLACE FUNCTION app_purge_expired_trash(days integer, max integer) RETURNS SETOF uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public, pg_temp
  AS $$
DECLARE d record;
BEGIN
  FOR d IN
    SELECT id, team_id, owner_id FROM document
    WHERE deleted_at IS NOT NULL AND deleted_at < now() - make_interval(days => greatest(days, 1))
    ORDER BY deleted_at LIMIT least(greatest(max, 1), 500)
    FOR UPDATE SKIP LOCKED
  LOOP
    INSERT INTO storage_garbage (key, document_id)
      SELECT DISTINCT r.storage_key, d.id FROM revision r WHERE r.document_id = d.id
      ON CONFLICT (key) DO NOTHING;
    UPDATE storage_usage u SET used_bytes = greatest(u.used_bytes - coalesce((SELECT sum(r.size) FROM revision r WHERE r.document_id = d.id), 0), 0)
      WHERE (u.team_id = d.team_id) OR (u.owner_id = d.owner_id);
    DELETE FROM document WHERE id = d.id;
    INSERT INTO audit_event (actor_id, team_id, document_id, action) VALUES (NULL, d.team_id, d.id, 'doc.purged');
    RETURN NEXT d.id;
  END LOOP;
END $$;
--> statement-breakpoint
-- Whether any revision still refers to a stored object (the cleanup worker asks before deleting one).
CREATE OR REPLACE FUNCTION app_storage_key_in_use(k text) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
  AS $$ SELECT EXISTS (SELECT 1 FROM revision WHERE storage_key = k) $$;
