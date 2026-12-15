# Euro payments release checklist

Use this checklist for the first release. Schema installation, service deployment and the financial conversion are separate operations. Record the responsible operator, UTC times, revision IDs and outcomes in a restricted release log. Keep credentials, customer IDs and exclusion files out of Git.

## Before changing production

- Confirm the terms, notice period, effective date and reimbursement process. The shared runbook calls for 30 days of advance notice. Check the actual notice record before converting customer balances. Retire promotions promising credits and refresh FAQs.
- Verify a restorable full backup. Check applied migration hashes and the exact outstanding set. WebApp owns migrations 0059, 0060 and 0061. Apply them in order using the approved migration path. Do not push a development schema into the shared database. The credit guards activate when opening grants exist.
- Confirm the inclusive VAT treatment of all seven products by customer market. Configure Stripe registrations and `DIRECT_STRIPE_TAX_CODES_JSON` for `ebook`, `premium_ebook`, `audiobook`, `self_print`, `image_edits`, `text_edits` and `print`. Check customer billing and print destination when they differ. Checkout currently requests a billing address and taxes the external share. Reconcile this basis for wallet splits and grants with the accountant.
- Map each of those keys prefixed with `direct_` in `KEYINVOICE_PRODUCT_IDS_BY_PACKAGE_KEY_JSON`. Confirm tax IDs and document series. Missing product codes block new Stripe-funded reservations. Missing, unsupported or inconsistent VAT stops direct invoice issuance. Compare gross, net and tax to the cent. Assign an operator for manual credit notes, including refunds that precede invoice issuance. Draft mode does not prove issuance.
- Check [analytics release controls](analytics/privacy-release.md) on a candidate with no customer traffic. Preserve both activation timestamps, privacy pause, aggregate setting, GA destination and Ads switch. Verify consent across both hosted origins. A missing or mismatched GA receipt must allow payment without attributing the session. Leave external delivery paused until verified.

## Deploy with direct payments disabled

Deploy **Notification Engine → Story Generation Workflow → WebApp → Admin**. The default root deployment script starts with WebApp. Select services explicitly in the required order. Verify each serving SHA, health, traffic and logs. A service build does not publish workflow definitions. Check deployed workflow revisions and callback destinations.

- Keep `DIRECT_PAYMENTS_ENABLED` off on WebApp, Admin and Notification Engine. SGW uses per-job funding. Verify the SGW callback URL and shared webhook secret, Admin OIDC audience and identities, storage access, PDF archive and notification delivery.
- Check signed Stripe events at `/api/payments/stripe/webhook`, including delayed legacy events, refunds and duplicates. Schedule authenticated POST `/api/internal/direct-payments/jobs/reconcile` every five minutes. Verify the print reconciliation and fiscal workers at `/api/internal/print/jobs/reconcile` and `/api/internal/referrals/jobs/drain` even with referral enrollment disabled.
- Pause automatic print release before testing. Confirm Lulu environment, SKUs, allowed destinations, cost limits, callback signature and proof gates. Check both Standard and Ground and square approval. Verify cancellation before supplier submission. A hold alone does not confirm cancellation.

## Configure the first release while sales are disabled

The [KeyInvoice flags file](../scripts/direct-keyinvoice-flags.json) contains the four original and seven new product IDs and the company’s 6% and 23% tax IDs. Compare these two maps with the current service before use. Merge any newer entries. The command replaces those two maps and creates a Cloud Run revision. Run it from WebApp during the approved release after migration and compatible deployment. Verify the serving revision and settings again. Configure the approved Stripe product codes separately.

```powershell
gcloud.cmd run services update mythoria-webapp --project=oceanic-beach-460916-n5 --region=europe-west9 --flags-file=scripts/direct-keyinvoice-flags.json
```

The five-minute job was provisioned paused on 15 December 2026. After confirming the new authenticated endpoint, migrations and runtime configuration, resume it once. Verify the first scheduled POST succeeds and inspect any failures before reopening sales.

```powershell
gcloud.cmd scheduler jobs resume mythoria-direct-payments-reconcile --project=oceanic-beach-460916-n5 --location=europe-west9
```

## Manual fiscal review

- A failed document with `direct_tax_review_required` needs comparison with the Stripe Checkout breakdown. Only confirmed inclusive Portuguese country-level VAT with an exact configured rate and consistent cents is accepted. Check the captured amount and wallet split. Correct the mapping if appropriate and retry through the existing guarded workflow. Never override an unknown rate with 6%. Existing credit orders retain their earlier rules.
- For `credit_note_required`, check the settled Stripe amount and any existing KeyInvoice document. An early refund can leave no invoice number. Establish the original document status before making any correction. If the insert outcome is uncertain, reconcile the original first. Issue any required credit note manually and record the resolution. A stored original invoice stays downloadable. No automatic credit note is sent.

## Convert once under a write freeze

1. Reconcile duplicate debits, unmatched purchases, closed accounts with positive balances and pending print tickets. Stop registration, credit writes and new paid work. Drain legacy sessions and generation jobs, including retries, abandoned publishes and uncompensated delivery failures. Keep processing existing callbacks. Take another verified backup under the freeze.
2. In a restricted WebApp session with the intended database configuration, run `node scripts/direct-payment-cutover.cjs --at <UTC-ISO>` to list test candidates. Verify every candidate. Store only confirmed test author IDs in a private JSON array. Repeat with `--exclude <private-json>` and the same instant for a read-only summary and digest. Stop on any discrepancy.
3. Reconcile the totals. Each eligible credit becomes €1. An untouched initial five-credit grant on an account older than 30 days with no generated book becomes a standard eBook gift. Preserve purchased value. Check the exact age boundary, edits and excluded accounts.
4. Only after approval repeat the identical command with `--apply --reviewed --backup <verified-backup-id> --digest <approved-digest>`. The backup ID is an attestation. Validate every wallet and grant journal before enabling the three switches together under the freeze. Refresh cached pricing and terms.

## Verify before reopening

Use controlled accounts. Check registration, the free standard eBook, paid standard and premium books, audio, PDF, edits, translation and printed books. Confirm each displayed total, receipt, balance, invoice, fulfillment, notification and refund. Use Stripe test cards only in a sandbox. Live transactions and supplier releases have real consequences.

Stop on unexpected tax, duplicate charges, incorrect grants, unconfirmed print release or missing fulfillment. After conversion, pause sales and registration, preserve webhooks and recovery workers, and roll forward. Never resume legacy spending.
