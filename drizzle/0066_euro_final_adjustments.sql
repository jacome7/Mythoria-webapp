CREATE TABLE "payment_reviews" (
	"key" text PRIMARY KEY NOT NULL,
	"author_id" uuid NOT NULL,
	"reason" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"resolved_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "promotion_code_redemptions" ALTER COLUMN "credits_granted" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "promotion_codes" ALTER COLUMN "credit_amount" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "print_fulfillment_settings" ADD COLUMN "hardcover_enabled" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "print_fulfillment_settings" ADD COLUMN "ground_enabled" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "promotion_code_redemptions" ADD COLUMN "granted_cents" integer;--> statement-breakpoint
ALTER TABLE "promotion_codes" ADD COLUMN "amount_cents" integer;--> statement-breakpoint
ALTER TABLE "direct_orders" ADD COLUMN "consumed_at" timestamp with time zone;
--> statement-breakpoint
-- Preserve existing availability once. Catalogue prices and operational switches are independent thereafter.
UPDATE print_fulfillment_settings SET
 hardcover_enabled = EXISTS (SELECT 1 FROM pricing WHERE service_code = 'printedHardCover' AND is_active AND credits > 0),
 ground_enabled = EXISTS (SELECT 1 FROM pricing WHERE service_code = 'printedFasterDelivery' AND is_active AND credits > 0)
WHERE id = 'global';
