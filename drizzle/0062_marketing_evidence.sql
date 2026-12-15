CREATE TABLE "analytics_signup_handoffs" (
	"handoff_id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"binding_hash" varchar(64) NOT NULL,
	"attribution_id" uuid NOT NULL,
	"consent_version" integer NOT NULL,
	"consent_choice_at" timestamp with time zone NOT NULL,
	"client_id" varchar(100) NOT NULL,
	"session_id" bigint NOT NULL,
	"consent" jsonb NOT NULL,
	"campaign" jsonb,
	"landing_path" varchar(160),
	"occurred_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"consumed_at" timestamp with time zone,
	"author_id" uuid
);
--> statement-breakpoint
ALTER TABLE "analytics_attributions" ADD COLUMN "consent_version" integer;--> statement-breakpoint
ALTER TABLE "analytics_attributions" ADD COLUMN "consent_choice_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "analytics_attributions" ADD COLUMN "advertising_revoked_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "analytics_signup_handoffs" ADD CONSTRAINT "analytics_signup_handoffs_attribution_id_analytics_attributions_attribution_id_fk" FOREIGN KEY ("attribution_id") REFERENCES "public"."analytics_attributions"("attribution_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "analytics_signup_handoffs" ADD CONSTRAINT "analytics_signup_handoffs_author_id_authors_author_id_fk" FOREIGN KEY ("author_id") REFERENCES "public"."authors"("author_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "signup_handoff_expiry_idx" ON "analytics_signup_handoffs" USING btree ("expires_at");