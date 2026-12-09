CREATE TABLE "entitlement" (
	"team_id" uuid PRIMARY KEY NOT NULL,
	"stripe_customer_id" text NOT NULL,
	"stripe_subscription_id" text,
	"status" text,
	"seats" integer DEFAULT 0 NOT NULL,
	"current_period_end" timestamp with time zone,
	"cancel_at_period_end" boolean DEFAULT false NOT NULL,
	"livemode" boolean NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "entitlement_customer" CHECK ("entitlement"."stripe_customer_id" ~ '^cus_[A-Za-z0-9]+$'),
	CONSTRAINT "entitlement_subscription" CHECK ("entitlement"."stripe_subscription_id" is null or "entitlement"."stripe_subscription_id" ~ '^sub_[A-Za-z0-9]+$'),
	CONSTRAINT "entitlement_seats" CHECK ("entitlement"."seats" between 0 and 100000),
	CONSTRAINT "entitlement_status" CHECK ("entitlement"."status" is null or char_length("entitlement"."status") between 1 and 40)
);
--> statement-breakpoint
CREATE TABLE "stripe_event" (
	"id" text PRIMARY KEY NOT NULL,
	"type" text NOT NULL,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "stripe_event_id" CHECK ("stripe_event"."id" ~ '^evt_[A-Za-z0-9]+$')
);
--> statement-breakpoint
ALTER TABLE "entitlement" ADD CONSTRAINT "entitlement_team_id_organization_id_fk" FOREIGN KEY ("team_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "entitlement_customer_unique" ON "entitlement" USING btree ("stripe_customer_id");--> statement-breakpoint
CREATE UNIQUE INDEX "entitlement_subscription_unique" ON "entitlement" USING btree ("stripe_subscription_id");--> statement-breakpoint
CREATE INDEX "stripe_event_received_idx" ON "stripe_event" USING btree ("received_at");--> statement-breakpoint
-- A link's space too, so the server can check the space's plan before anyone joins by it.
DROP FUNCTION app_find_link(uuid);
--> statement-breakpoint
CREATE FUNCTION app_find_link(doc uuid) RETURNS TABLE (id uuid, role text, secret_hash text, team_id uuid, owner_id uuid)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
  AS $$ SELECT l.id, l.role, l.secret_hash, l.team_id, l.owner_id FROM share_link l WHERE l.document_id = doc $$;
