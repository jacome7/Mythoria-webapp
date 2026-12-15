ALTER TABLE "print_fulfillment_settings" ADD COLUMN "automatic_partner_release" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "print_fulfillments" ADD COLUMN "printer_assignment" jsonb;--> statement-breakpoint
ALTER TABLE "print_fulfillments" ADD COLUMN "layout_reviews" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "print_fulfillments" ADD COLUMN "prior_source_run_id" uuid;--> statement-breakpoint
ALTER TABLE "print_fulfillments" ADD COLUMN "partner_dispatch_history" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
CREATE INDEX "print_partner_ready_idx" ON "print_fulfillments" USING btree ("updated_at") WHERE "print_fulfillments"."provider" = 'manual' AND "print_fulfillments"."status" = 'proof_ready' AND "print_fulfillments"."printer_assignment" IS NOT NULL;