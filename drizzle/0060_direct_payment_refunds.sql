CREATE TABLE "direct_order_refunds" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"order_id" uuid NOT NULL,
	"request_key" uuid NOT NULL,
	"amount_cents" integer NOT NULL,
	"actor_id" text,
	"status" text DEFAULT 'pending' NOT NULL,
	"provider_refund_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "direct_order_refunds_amount_check" CHECK ("direct_order_refunds"."amount_cents" > 0),
	CONSTRAINT "direct_order_refunds_status_check" CHECK ("direct_order_refunds"."status" in ('pending', 'requires_action', 'succeeded', 'failed', 'canceled'))
);
--> statement-breakpoint
ALTER TABLE "direct_orders" ADD COLUMN "restored_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "direct_orders" ADD COLUMN "balance_converted_cents" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "direct_order_refunds" ADD CONSTRAINT "direct_order_refunds_order_id_direct_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."direct_orders"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "direct_order_refunds_request_unique" ON "direct_order_refunds" USING btree ("order_id","request_key");--> statement-breakpoint
CREATE UNIQUE INDEX "direct_order_refunds_provider_unique" ON "direct_order_refunds" USING btree ("provider_refund_id");--> statement-breakpoint
CREATE INDEX "direct_order_refunds_status_idx" ON "direct_order_refunds" USING btree ("order_id","status");--> statement-breakpoint
ALTER TABLE "direct_orders" ADD CONSTRAINT "direct_orders_balance_conversion_check" CHECK ("direct_orders"."balance_converted_cents" between 0 and "direct_orders"."stripe_cents" - "direct_orders"."refunded_cents");