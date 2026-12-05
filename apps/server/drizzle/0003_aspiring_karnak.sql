CREATE TABLE "yjs_updates" (
	"id" serial PRIMARY KEY NOT NULL,
	"document_id" uuid NOT NULL,
	"update" "bytea" NOT NULL,
	"update_hash" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "documents" ADD COLUMN "last_compacted_seq" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "yjs_updates" ADD CONSTRAINT "yjs_updates_document_id_documents_id_fk" FOREIGN KEY ("document_id") REFERENCES "public"."documents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "yjs_updates_doc_hash_idx" ON "yjs_updates" USING btree ("document_id","update_hash");--> statement-breakpoint
CREATE INDEX "yjs_updates_doc_id_idx" ON "yjs_updates" USING btree ("document_id","id");