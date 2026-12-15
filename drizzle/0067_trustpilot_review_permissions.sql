CREATE TABLE "trustpilot_review_permissions" (
	"author_id" uuid PRIMARY KEY NOT NULL,
	"consent_id" uuid NOT NULL,
	"policy_version" text NOT NULL,
	"email_digest" text NOT NULL,
	"granted_at" timestamp with time zone NOT NULL,
	"revoked_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "trustpilot_review_permissions" ADD CONSTRAINT "trustpilot_review_permissions_author_id_authors_author_id_fk" FOREIGN KEY ("author_id") REFERENCES "public"."authors"("author_id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
-- Drizzle cannot express this trigger. Cover every email or login change, including
-- external identity sync, even if a previous address is subsequently restored.
CREATE FUNCTION public.revoke_trustpilot_permission() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
 UPDATE public.trustpilot_review_permissions SET revoked_at=now()
 WHERE author_id=NEW.author_id AND revoked_at IS NULL;
 RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER revoke_trustpilot_permission_after_identity_change
AFTER UPDATE OF email, clerk_user_id, account_closed_at ON public.authors
FOR EACH ROW WHEN (
 lower(btrim(OLD.email)) IS DISTINCT FROM lower(btrim(NEW.email))
 OR OLD.clerk_user_id IS DISTINCT FROM NEW.clerk_user_id
 OR OLD.account_closed_at IS DISTINCT FROM NEW.account_closed_at
)
EXECUTE FUNCTION public.revoke_trustpilot_permission();