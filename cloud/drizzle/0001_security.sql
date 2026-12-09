-- The second wall behind the repositories' WHERE clauses: row-level security on tenant tables (documents and the
-- rest arrive in phase 2 and each gets `ENABLE` + `FORCE ROW LEVEL SECURITY` and a policy calling the functions
-- below). Every request transaction sets `app.actor_id` (and for share links `app.link_id`) with
-- set_config(..., true); outside such a transaction both are empty and policies match nothing.
-- Roles: the migration owner runs this file; the server logs in as the app role, which only gets data access
-- (granted by `openpixel-cloud migrate`, which knows the role's name). Nobody else may create objects in `public`.
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app_actor_id() RETURNS uuid
  LANGUAGE sql STABLE PARALLEL SAFE
  AS $$ SELECT nullif(current_setting('app.actor_id', true), '')::uuid $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app_link_id() RETURNS uuid
  LANGUAGE sql STABLE PARALLEL SAFE
  AS $$ SELECT nullif(current_setting('app.link_id', true), '')::uuid $$;
--> statement-breakpoint
-- Is the current actor a member of this team (with one of these roles)? Policies call this one function.
CREATE OR REPLACE FUNCTION app_is_member(team uuid, roles text[] DEFAULT ARRAY['admin', 'editor', 'viewer']) RETURNS boolean
  LANGUAGE sql STABLE PARALLEL SAFE SECURITY INVOKER
  AS $$ SELECT EXISTS (SELECT 1 FROM member m WHERE m.organization_id = team AND m.user_id = app_actor_id() AND m.role = ANY (roles)) $$;
