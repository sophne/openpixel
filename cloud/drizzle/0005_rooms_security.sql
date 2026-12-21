-- Custom SQL migration file, put your code below! --
-- Live rooms (0004_rooms.sql) under row-level security, like the documents they belong to.
-- Anyone who may read the document may read its room and start it (its first state is the head revision, which
-- they can read anyway); only people who may write it add updates or claim client ids, each in their own name.
ALTER TABLE room_state ENABLE ROW LEVEL SECURITY;
ALTER TABLE room_state FORCE ROW LEVEL SECURITY;
CREATE POLICY room_state_read ON room_state FOR SELECT
  USING (EXISTS (SELECT 1 FROM document d WHERE d.id = document_id));
CREATE POLICY room_state_insert ON room_state FOR INSERT
  WITH CHECK (EXISTS (SELECT 1 FROM document d WHERE d.id = document_id));
CREATE POLICY room_state_update ON room_state FOR UPDATE
  USING (EXISTS (SELECT 1 FROM document d WHERE d.id = document_id))
  WITH CHECK (EXISTS (SELECT 1 FROM document d WHERE d.id = document_id));
CREATE POLICY room_state_delete ON room_state FOR DELETE USING (app_can_write_document(document_id));
--> statement-breakpoint
ALTER TABLE room_update ENABLE ROW LEVEL SECURITY;
ALTER TABLE room_update FORCE ROW LEVEL SECURITY;
CREATE POLICY room_update_read ON room_update FOR SELECT
  USING (EXISTS (SELECT 1 FROM document d WHERE d.id = document_id));
CREATE POLICY room_update_insert ON room_update FOR INSERT
  WITH CHECK (author_id = app_actor_id() AND app_can_write_document(document_id));
CREATE POLICY room_update_delete ON room_update FOR DELETE USING (app_can_write_document(document_id));
--> statement-breakpoint
ALTER TABLE room_client ENABLE ROW LEVEL SECURITY;
ALTER TABLE room_client FORCE ROW LEVEL SECURITY;
CREATE POLICY room_client_read ON room_client FOR SELECT
  USING (EXISTS (SELECT 1 FROM document d WHERE d.id = document_id));
CREATE POLICY room_client_insert ON room_client FOR INSERT
  WITH CHECK (user_id = app_actor_id() AND app_can_write_document(document_id));
CREATE POLICY room_client_delete ON room_client FOR DELETE USING (app_can_write_document(document_id));
--> statement-breakpoint
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['room_state', 'room_update', 'room_client'] LOOP
    EXECUTE format('CREATE POLICY %I ON %I TO %I USING (true) WITH CHECK (true)', t || '_maintenance', t, current_user);
  END LOOP;
END $$;
