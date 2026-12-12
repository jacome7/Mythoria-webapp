ALTER TABLE "print_fulfillment_settings" ADD COLUMN "proof_review_hours" integer DEFAULT 24 NOT NULL;--> statement-breakpoint
ALTER TABLE "print_fulfillment_settings" ADD COLUMN "automatic_lulu_release" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "print_fulfillments" ADD COLUMN "proof_reviews" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "print_fulfillments" ADD COLUMN "proof_review_issues" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "print_fulfillments" ADD COLUMN "next_automatic_release_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "print_fulfillments" ADD COLUMN "receipt_next_attempt_at" timestamp with time zone;--> statement-breakpoint
CREATE INDEX "print_fulfillment_auto_release_idx" ON "print_fulfillments" USING btree ("next_automatic_release_at") WHERE "print_fulfillments"."provider" = 'lulu' AND "print_fulfillments"."status" = 'proof_ready' AND "print_fulfillments"."next_automatic_release_at" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "print_fulfillment_receipt_retry_idx" ON "print_fulfillments" USING btree ("receipt_next_attempt_at") WHERE "print_fulfillments"."receipt_next_attempt_at" IS NOT NULL;
