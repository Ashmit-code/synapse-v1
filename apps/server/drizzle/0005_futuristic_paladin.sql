CREATE TYPE "public"."version_checkpoint_type" AS ENUM('manual', 'auto', 'restore');--> statement-breakpoint
CREATE TABLE "document_versions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"document_id" uuid NOT NULL,
	"version_number" integer NOT NULL,
	"checkpoint_type" "version_checkpoint_type" DEFAULT 'manual' NOT NULL,
	"label" text,
	"title" text NOT NULL,
	"page_count" integer DEFAULT 1 NOT NULL,
	"yjs_snapshot" "bytea" NOT NULL,
	"snapshot_hash" text NOT NULL,
	"restored_from_version_id" uuid,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "whiteboard_versions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"whiteboard_id" uuid NOT NULL,
	"version_number" integer NOT NULL,
	"checkpoint_type" "version_checkpoint_type" DEFAULT 'manual' NOT NULL,
	"label" text,
	"title" text NOT NULL,
	"object_count" integer DEFAULT 0 NOT NULL,
	"yjs_snapshot" "bytea" NOT NULL,
	"snapshot_hash" text NOT NULL,
	"restored_from_version_id" uuid,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "document_versions" ADD CONSTRAINT "document_versions_document_id_documents_id_fk" FOREIGN KEY ("document_id") REFERENCES "public"."documents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "document_versions" ADD CONSTRAINT "document_versions_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "whiteboard_versions" ADD CONSTRAINT "whiteboard_versions_whiteboard_id_whiteboards_id_fk" FOREIGN KEY ("whiteboard_id") REFERENCES "public"."whiteboards"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "whiteboard_versions" ADD CONSTRAINT "whiteboard_versions_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "document_versions_doc_num_idx" ON "document_versions" USING btree ("document_id","version_number");--> statement-breakpoint
CREATE INDEX "document_versions_doc_created_idx" ON "document_versions" USING btree ("document_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "whiteboard_versions_wb_num_idx" ON "whiteboard_versions" USING btree ("whiteboard_id","version_number");--> statement-breakpoint
CREATE INDEX "whiteboard_versions_wb_created_idx" ON "whiteboard_versions" USING btree ("whiteboard_id","created_at");