-- Keep the statement guards from 0061. PostgreSQL's ON DELETE SET NULL
-- executes a nested UPDATE even when the deleted story has no ledger rows.
CREATE OR REPLACE FUNCTION public.reject_retired_credit_writes() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.direct_entitlement_ledger
    WHERE kind = 'grant' AND action_id = 'registration' AND product = 'legacy_migration'
  ) THEN
    RETURN NULL;
  END IF;

  IF TG_RELID = 'public.credit_ledger'::regclass AND TG_OP = 'UPDATE' THEN
    -- Check depth at statement entry, before the queued AFTER ROW checks.
    IF TG_LEVEL = 'STATEMENT' THEN
      IF pg_trigger_depth() > 1 THEN
        RETURN NULL;
      END IF;
    ELSIF OLD.story_id IS NOT NULL AND NEW.story_id IS NULL
      AND NOT EXISTS (SELECT 1 FROM public.stories WHERE story_id = OLD.story_id)
      AND (to_jsonb(OLD) - 'story_id') = (to_jsonb(NEW) - 'story_id')
    THEN
      -- Compare the final row after all BEFORE triggers have run.
      RETURN NULL;
    END IF;
  END IF;

  RAISE EXCEPTION 'Legacy credit ledger retired. Reconcile in direct payments.' USING ERRCODE = '55000';
END;
$$;
--> statement-breakpoint
CREATE TRIGGER reject_retired_credit_ledger_row_update
  AFTER UPDATE ON public.credit_ledger
  FOR EACH ROW EXECUTE FUNCTION public.reject_retired_credit_writes();
--> statement-breakpoint
-- A legacy checkout handler can be waiting on the conversion lock or still
-- reachable through a tagged revision. Stop it before Stripe session creation.
-- Existing orders must still accept webhooks, refunds and reconciliation.
CREATE FUNCTION public.reject_retired_credit_checkout() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM public.direct_entitlement_ledger
    WHERE kind = 'grant' AND action_id = 'registration' AND product = 'legacy_migration'
  ) THEN
    RAISE EXCEPTION 'Legacy credit checkout retired.' USING ERRCODE = '55000';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER reject_retired_credit_checkout
  BEFORE INSERT ON public.payment_orders
  FOR EACH ROW WHEN ((NEW.credit_bundle ->> 'credits')::numeric > 0)
  EXECUTE FUNCTION public.reject_retired_credit_checkout();
