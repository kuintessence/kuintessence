CREATE TABLE "queue_native_profiles" (
	"queue_id" varchar(255) PRIMARY KEY NOT NULL,
	"job_id" uuid NOT NULL,
	"revision" integer NOT NULL,
	"applied_by" uuid,
	"applied_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "jobs" ADD COLUMN "native_profile" jsonb;--> statement-breakpoint
ALTER TABLE "queue_native_profiles" ADD CONSTRAINT "queue_native_profiles_queue_id_scheduler_queues_queue_id_fk" FOREIGN KEY ("queue_id") REFERENCES "public"."scheduler_queues"("queue_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "queue_native_profiles" ADD CONSTRAINT "queue_native_profiles_job_id_jobs_id_fk" FOREIGN KEY ("job_id") REFERENCES "public"."jobs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "queue_native_profiles" ADD CONSTRAINT "queue_native_profiles_applied_by_users_id_fk" FOREIGN KEY ("applied_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;