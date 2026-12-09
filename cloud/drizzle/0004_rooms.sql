CREATE TABLE "room_client" (
	"document_id" uuid NOT NULL,
	"generation" uuid NOT NULL,
	"client_id" bigint NOT NULL,
	"user_id" uuid NOT NULL,
	CONSTRAINT "room_client_document_id_generation_client_id_pk" PRIMARY KEY("document_id","generation","client_id")
);
--> statement-breakpoint
CREATE TABLE "room_state" (
	"document_id" uuid PRIMARY KEY NOT NULL,
	"generation" uuid NOT NULL,
	"state" "bytea" NOT NULL,
	"upto" bigint DEFAULT 0 NOT NULL,
	"revision" integer NOT NULL,
	"saved_upto" bigint DEFAULT 0 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "room_state_revision" CHECK ("room_state"."revision" >= 1 and "room_state"."upto" >= 0 and "room_state"."saved_upto" >= 0)
);
--> statement-breakpoint
CREATE TABLE "room_update" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "room_update_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"document_id" uuid NOT NULL,
	"generation" uuid NOT NULL,
	"data" "bytea" NOT NULL,
	"author_id" uuid,
	"at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "document" ADD COLUMN "room_epoch" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "room_client" ADD CONSTRAINT "room_client_document_id_document_id_fk" FOREIGN KEY ("document_id") REFERENCES "public"."document"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "room_client" ADD CONSTRAINT "room_client_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "room_state" ADD CONSTRAINT "room_state_document_id_document_id_fk" FOREIGN KEY ("document_id") REFERENCES "public"."document"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "room_update" ADD CONSTRAINT "room_update_document_id_document_id_fk" FOREIGN KEY ("document_id") REFERENCES "public"."document"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "room_update" ADD CONSTRAINT "room_update_author_id_user_id_fk" FOREIGN KEY ("author_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "room_update_document_idx" ON "room_update" USING btree ("document_id","id");