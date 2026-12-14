-- Inactive until the first opening journal is committed. A stale revision must never
-- spend the same legacy balance after it has been copied into a euro wallet.
CREATE FUNCTION reject_retired_credit_writes() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
 IF EXISTS (SELECT 1 FROM public.direct_entitlement_ledger
             WHERE kind='grant' AND action_id='registration' AND product='legacy_migration') THEN
   RAISE EXCEPTION 'Legacy credit ledger retired. Reconcile in direct payments.' USING ERRCODE='55000';
 END IF;
 RETURN NULL;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER reject_retired_credit_ledger
 BEFORE INSERT OR UPDATE OR DELETE ON "credit_ledger"
 FOR EACH STATEMENT EXECUTE FUNCTION reject_retired_credit_writes();
--> statement-breakpoint
CREATE TRIGGER reject_retired_credit_balances
 BEFORE INSERT OR UPDATE OR DELETE ON "author_credit_balances"
 FOR EACH STATEMENT EXECUTE FUNCTION reject_retired_credit_writes();
