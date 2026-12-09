CREATE TABLE "agent_module_inventories" (
	"agent_id" varchar(255) PRIMARY KEY NOT NULL,
	"provider_org_id" uuid NOT NULL,
	"modules" jsonb NOT NULL,
	"revision" integer NOT NULL,
	"updated_by" uuid,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "agent_module_inventories" ADD CONSTRAINT "agent_module_inventories_agent_id_agents_agent_id_fk" FOREIGN KEY ("agent_id") REFERENCES "public"."agents"("agent_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_module_inventories" ADD CONSTRAINT "agent_module_inventories_provider_org_id_orgs_id_fk" FOREIGN KEY ("provider_org_id") REFERENCES "public"."orgs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_module_inventories" ADD CONSTRAINT "agent_module_inventories_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;