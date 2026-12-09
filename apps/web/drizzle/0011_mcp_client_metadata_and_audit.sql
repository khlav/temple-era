CREATE TABLE "oauth_tool_call" (
	"id" uuid PRIMARY KEY NOT NULL,
	"connection_id" uuid NOT NULL,
	"tool" varchar(64) NOT NULL,
	"arguments" jsonb,
	"ok" boolean NOT NULL,
	"error" text,
	"duration_ms" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "oauth_client" ALTER COLUMN "id" SET DATA TYPE text;--> statement-breakpoint
ALTER TABLE "oauth_connection" ALTER COLUMN "client_id" SET DATA TYPE text;--> statement-breakpoint
ALTER TABLE "oauth_client" ADD COLUMN "metadata_document" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "oauth_client" ADD COLUMN "fetched_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "oauth_tool_call" ADD CONSTRAINT "oauth_tool_call_connection_id_oauth_connection_id_fk" FOREIGN KEY ("connection_id") REFERENCES "public"."oauth_connection"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "oauth_tool_call__connection_created_idx" ON "oauth_tool_call" USING btree ("connection_id","created_at");