CREATE TABLE "direct_print_checkouts" (
	"order_id" uuid PRIMARY KEY NOT NULL,
	"snapshot" jsonb NOT NULL,
	"next_attempt_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "direct_print_checkouts" ADD CONSTRAINT "direct_print_checkouts_order_id_direct_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."direct_orders"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "direct_print_checkouts_due_idx" ON "direct_print_checkouts" USING btree ("next_attempt_at");