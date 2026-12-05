CREATE TABLE "whiteboard_yjs_updates" (
	"id" serial PRIMARY KEY NOT NULL,
	"whiteboard_id" uuid NOT NULL,
	"update" "bytea" NOT NULL,
	"update_hash" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "whiteboards" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"title" text DEFAULT 'Untitled Whiteboard' NOT NULL,
	"object_count" integer DEFAULT 0 NOT NULL,
	"yjs_snapshot" "bytea",
	"last_compacted_seq" integer DEFAULT 0 NOT NULL,
	"created_by" uuid NOT NULL,
	"updated_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "whiteboard_yjs_updates" ADD CONSTRAINT "whiteboard_yjs_updates_whiteboard_id_whiteboards_id_fk" FOREIGN KEY ("whiteboard_id") REFERENCES "public"."whiteboards"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "whiteboards" ADD CONSTRAINT "whiteboards_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "whiteboards" ADD CONSTRAINT "whiteboards_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "whiteboards" ADD CONSTRAINT "whiteboards_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "whiteboard_yjs_updates_wb_hash_idx" ON "whiteboard_yjs_updates" USING btree ("whiteboard_id","update_hash");--> statement-breakpoint
CREATE INDEX "whiteboard_yjs_updates_wb_id_idx" ON "whiteboard_yjs_updates" USING btree ("whiteboard_id","id");