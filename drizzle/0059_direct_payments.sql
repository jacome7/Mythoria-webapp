CREATE TABLE "direct_edit_jobs" (
	"job_id" uuid PRIMARY KEY NOT NULL,
	"author_id" uuid NOT NULL,
	"story_id" uuid NOT NULL,
	"product" varchar(20) NOT NULL,
	"request_fingerprint" varchar(64) NOT NULL,
	"chapter_numbers" jsonb NOT NULL,
	"status" varchar(16) DEFAULT 'pending' NOT NULL,
	"result" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "direct_entitlement_ledger" (
	"entry_id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"author_id" uuid NOT NULL,
	"action_id" text NOT NULL,
	"kind" text NOT NULL,
	"product" text,
	"free_ebooks" integer DEFAULT 0 NOT NULL,
	"free_image_edits" integer DEFAULT 0 NOT NULL,
	"free_text_edits" integer DEFAULT 0 NOT NULL,
	"purchased_image_edits" integer DEFAULT 0 NOT NULL,
	"purchased_text_edits" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "direct_entitlements" (
	"author_id" uuid PRIMARY KEY NOT NULL,
	"free_ebooks" integer DEFAULT 0 NOT NULL,
	"free_image_edits" integer DEFAULT 0 NOT NULL,
	"free_text_edits" integer DEFAULT 0 NOT NULL,
	"purchased_image_edits" integer DEFAULT 0 NOT NULL,
	"purchased_text_edits" integer DEFAULT 0 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "direct_entitlement_balances_nonnegative" CHECK (least("direct_entitlements"."free_ebooks", "direct_entitlements"."free_image_edits", "direct_entitlements"."free_text_edits", "direct_entitlements"."purchased_image_edits", "direct_entitlements"."purchased_text_edits") >= 0)
);
--> statement-breakpoint
CREATE TABLE "direct_orders" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"author_id" uuid NOT NULL,
	"request_key" uuid NOT NULL,
	"product" text NOT NULL,
	"target_id" uuid,
	"options" jsonb,
	"request_hash" text NOT NULL,
	"status" text NOT NULL,
	"price_cents" integer NOT NULL,
	"wallet_cents" integer NOT NULL,
	"stripe_cents" integer NOT NULL,
	"is_free" boolean DEFAULT false NOT NULL,
	"payment_order_id" uuid,
	"action_id" uuid,
	"return_url" text,
	"expires_at" timestamp with time zone,
	"captured_at" timestamp with time zone,
	"refunded_cents" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "direct_orders_status_check" CHECK ("direct_orders"."status" in ('pending_payment', 'ready', 'consumed', 'expired', 'refunded')),
	CONSTRAINT "direct_orders_product_check" CHECK ("direct_orders"."product" in ('ebook', 'premium_ebook', 'audiobook', 'self_print', 'image_edits', 'text_edits', 'print')),
	CONSTRAINT "direct_orders_amounts_check" CHECK ("direct_orders"."wallet_cents" >= 0 and ("direct_orders"."stripe_cents" = 0 or "direct_orders"."stripe_cents" >= 50) and "direct_orders"."price_cents" = "direct_orders"."wallet_cents" + "direct_orders"."stripe_cents" and "direct_orders"."is_free" = ("direct_orders"."price_cents" = 0) and "direct_orders"."refunded_cents" between 0 and "direct_orders"."stripe_cents")
);
--> statement-breakpoint
CREATE TABLE "direct_wallet_ledger" (
	"entry_id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"author_id" uuid NOT NULL,
	"order_id" uuid,
	"amount_cents" integer NOT NULL,
	"kind" text NOT NULL,
	"idempotency_key" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "direct_wallet_ledger_amount_nonzero" CHECK ("direct_wallet_ledger"."amount_cents" <> 0)
);
--> statement-breakpoint
CREATE TABLE "direct_wallets" (
	"author_id" uuid PRIMARY KEY NOT NULL,
	"balance_cents" integer DEFAULT 0 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "direct_wallet_balance_nonnegative" CHECK ("direct_wallets"."balance_cents" >= 0)
);
--> statement-breakpoint
ALTER TABLE "story_generation_requests" ADD COLUMN "direct_order_id" uuid;--> statement-breakpoint
ALTER TABLE "direct_edit_jobs" ADD CONSTRAINT "direct_edit_jobs_author_id_authors_author_id_fk" FOREIGN KEY ("author_id") REFERENCES "public"."authors"("author_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "direct_edit_jobs" ADD CONSTRAINT "direct_edit_jobs_story_id_stories_story_id_fk" FOREIGN KEY ("story_id") REFERENCES "public"."stories"("story_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "direct_entitlement_ledger" ADD CONSTRAINT "direct_entitlement_ledger_author_id_authors_author_id_fk" FOREIGN KEY ("author_id") REFERENCES "public"."authors"("author_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "direct_entitlements" ADD CONSTRAINT "direct_entitlements_author_id_authors_author_id_fk" FOREIGN KEY ("author_id") REFERENCES "public"."authors"("author_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "direct_orders" ADD CONSTRAINT "direct_orders_author_id_authors_author_id_fk" FOREIGN KEY ("author_id") REFERENCES "public"."authors"("author_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "direct_orders" ADD CONSTRAINT "direct_orders_payment_order_id_payment_orders_order_id_fk" FOREIGN KEY ("payment_order_id") REFERENCES "public"."payment_orders"("order_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "direct_wallet_ledger" ADD CONSTRAINT "direct_wallet_ledger_author_id_authors_author_id_fk" FOREIGN KEY ("author_id") REFERENCES "public"."authors"("author_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "direct_wallet_ledger" ADD CONSTRAINT "direct_wallet_ledger_order_id_direct_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."direct_orders"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "direct_wallets" ADD CONSTRAINT "direct_wallets_author_id_authors_author_id_fk" FOREIGN KEY ("author_id") REFERENCES "public"."authors"("author_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "direct_entitlement_ledger_entry_unique" ON "direct_entitlement_ledger" USING btree ("author_id","action_id","kind");--> statement-breakpoint
CREATE UNIQUE INDEX "direct_orders_request_unique" ON "direct_orders" USING btree ("author_id","request_key");--> statement-breakpoint
CREATE UNIQUE INDEX "direct_orders_payment_unique" ON "direct_orders" USING btree ("payment_order_id");--> statement-breakpoint
CREATE UNIQUE INDEX "direct_orders_action_unique" ON "direct_orders" USING btree ("author_id","product","action_id");--> statement-breakpoint
CREATE INDEX "direct_orders_target_idx" ON "direct_orders" USING btree ("author_id","target_id","product","status");--> statement-breakpoint
CREATE INDEX "direct_orders_expiry_idx" ON "direct_orders" USING btree ("status","expires_at");--> statement-breakpoint
CREATE UNIQUE INDEX "direct_wallet_ledger_entry_unique" ON "direct_wallet_ledger" USING btree ("author_id","idempotency_key");