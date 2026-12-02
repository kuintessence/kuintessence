CREATE TABLE "agent_module_scans" (
	"agent_id" varchar(255) PRIMARY KEY NOT NULL,
	"provider_org_id" uuid NOT NULL,
	"interval_hours" integer DEFAULT 24 NOT NULL,
	"scopes" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"revision" integer DEFAULT 0 NOT NULL,
	"requested_by" uuid,
	"next_run_at" timestamp DEFAULT now(),
	"lease" uuid,
	"lease_until" timestamp,
	"last_attempt" timestamp,
	"observations" jsonb DEFAULT '[]'::jsonb NOT NULL
);
--> statement-breakpoint
ALTER TABLE "agent_module_scans" ADD CONSTRAINT "agent_module_scans_agent_id_agents_agent_id_fk" FOREIGN KEY ("agent_id") REFERENCES "public"."agents"("agent_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_module_scans" ADD CONSTRAINT "agent_module_scans_provider_org_id_orgs_id_fk" FOREIGN KEY ("provider_org_id") REFERENCES "public"."orgs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_module_scans" ADD CONSTRAINT "agent_module_scans_requested_by_users_id_fk" FOREIGN KEY ("requested_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;