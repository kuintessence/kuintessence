ALTER TABLE "jobs" ADD COLUMN "native_request_id" uuid;--> statement-breakpoint
ALTER TABLE "jobs" ADD COLUMN "native_request_digest" varchar(64);--> statement-breakpoint
ALTER TABLE "native_access_requests" ADD COLUMN "site_binding" jsonb;--> statement-breakpoint
CREATE UNIQUE INDEX "jobs_native_request_idx" ON "jobs" USING btree ("submitted_by","native_request_id") WHERE "jobs"."native_request_id" is not null;