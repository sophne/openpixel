CREATE TABLE "document_grant" (
	"document_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"team_id" uuid,
	"owner_id" uuid,
	"role" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "document_grant_document_id_user_id_pk" PRIMARY KEY("document_id","user_id"),
	CONSTRAINT "document_grant_role" CHECK ("document_grant"."role" in ('editor', 'viewer')),
	CONSTRAINT "document_grant_one_space" CHECK (("document_grant"."team_id" is null) <> ("document_grant"."owner_id" is null))
);
--> statement-breakpoint
CREATE TABLE "share_link" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"document_id" uuid NOT NULL,
	"team_id" uuid,
	"owner_id" uuid,
	"secret_hash" text NOT NULL,
	"role" text NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "share_link_role" CHECK ("share_link"."role" in ('editor', 'viewer')),
	CONSTRAINT "share_link_secret_hash" CHECK ("share_link"."secret_hash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "share_link_one_space" CHECK (("share_link"."team_id" is null) <> ("share_link"."owner_id" is null))
);
--> statement-breakpoint
ALTER TABLE "document_grant" ADD CONSTRAINT "document_grant_document_id_document_id_fk" FOREIGN KEY ("document_id") REFERENCES "public"."document"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "document_grant" ADD CONSTRAINT "document_grant_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "document_grant" ADD CONSTRAINT "document_grant_team_id_organization_id_fk" FOREIGN KEY ("team_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "document_grant" ADD CONSTRAINT "document_grant_owner_id_user_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "share_link" ADD CONSTRAINT "share_link_document_id_document_id_fk" FOREIGN KEY ("document_id") REFERENCES "public"."document"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "share_link" ADD CONSTRAINT "share_link_team_id_organization_id_fk" FOREIGN KEY ("team_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "share_link" ADD CONSTRAINT "share_link_owner_id_user_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "share_link" ADD CONSTRAINT "share_link_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "document_grant_user_idx" ON "document_grant" USING btree ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "share_link_document_unique" ON "share_link" USING btree ("document_id");--> statement-breakpoint
CREATE UNIQUE INDEX "share_link_secret_unique" ON "share_link" USING btree ("secret_hash");