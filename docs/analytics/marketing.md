# Marketing measurement and release

GA4 purchase requires a verified external capture and tax/shipping allocation. Use the original consent for Ads. A verified live gross capture may qualify for Ads even when bundled Ground delivery leaves GA4 allocation unresolved. Keep legacy purchase event history on its original basis.

## Business truth and privacy

WebApp migration 0062 adds nullable grant fields and a short-lived sign-up handoff. Rehearse on isolated PostgreSQL and verify the SQL and journal before a separately authorised migration. Admin owns the daily reporting cache in its backoffice database. Neither migration changes balances, historic outbox decisions or the direct payment switch.

The purpose of internal reporting is to measure service use, reconcile orders and understand unit economics. The proposed basis for limited internal analysis of existing operational records is legitimate interest under GDPR Article 6(1)(f). Before activation document the necessity and balancing assessment, including user expectations, objections and the impact on children. Do not extend the purpose to customer targeting. Keep access restricted to authorised service accounts and authenticated managers. Management views and job output contain aggregates only. Financial and account records follow the existing retention schedule. Do not create another customer history in the marketing cache.

Anonymous counters record UTC document requests by fixed surface. They contain no visitor identifiers and do not capture every client navigation. Historical broad categories stay broad. The privacy pause and the anonymous measurement switch override collection. Optional measurement requires consent. The signup cookie binds a random handoff for 30 minutes. Consumed evidence is restricted to 30 days. The GA client and session on an order are frozen. Suppression is final even after a later grant. Never repurpose a later login, another device or account history to repair a conversion.

## Receipt retries and original sessions

A first-party receipt can be pending while the isolated tag starts. A pending identifier is never a GA4 client. The browser coalesces identical captures and retains a random retry key for up to two minutes of reuse within the same analytics choice. A successful response clears the key. PostgreSQL resolves racing inserts through the receipt primary key. A small positive clock offset permits one bounded retry with the same choice. A future choice cannot authorize an event early.

For generation and print, the server verifies the owner, receipt and grant before storing the action identity. A paid Direct Payment action uses its original Stripe-funded order snapshot. A private page without a browser pair can use the current owner's matching receipt only with a session less than 30 minutes old. Checkout always requires a fresh pair. The existing JSON consent field carries an internal actionGrantMs for the delivery worker. A null value prevents later enrichment. The worker checks the original grant and owner again and never sends this internal field to vendors. No schema migration is required.

Compare receipt creation and upgrade counts with action context failures by reason. Check the original client and session against exported events. Count distinct business operations separately from receipts. A blocked tag, missing evidence or withdrawal should never prevent service delivery.

## Authentication and shared reading

On the last measurable public page, the WebApp captures the current GA session and sends a same-origin POST to `/api/analytics/attribution/signup`. The `prepare` action binds the receipt to a 30-minute HttpOnly cookie and returns an opaque `auth_ref`. It does not record a conversion. A restricted page may use the same browser's existing grant and real session if the session started less than 30 minutes ago. Without that evidence the user continues normally. Auth pages never load the tag.

Direct registration and the switch from sign-in, including Clerk's signup link, use the `signup` action. It queues one `sign_up_started` per handoff. Count these starts separately from neutral preparations. The existing link endpoint confirms the Clerk account creation time and consumes the original browser binding. A provider transfer that creates an account without an explicit signup screen can confirm a completion without an observed start. Do not infer an earlier intent from a Login click.

POST `/api/analytics/attribution/login` accepts a prepared reference. It checks the active Clerk session and requires the account to predate the attempt and the new session to follow it. The session digest deduplicates tabs. Unknown authentication strategies remain `unknown`. Only the original matching grant may dispatch. Auth references and return destinations stay out of GA4.

PATCH `/api/stories/[storyId]/share` records a successful handoff with its action ID, method and scope. POST `/api/analytics/qualified-share` distinguishes arrival from reader engagement. See [sharing rules](privacy-release.md#story-sharing). Signup and purchase can carry a separate assist from a qualified read on the same receipt and account in the preceding 720 hours. Never change acquisition, client or session based on assistance.

## Payment contract

Only a confirmed positive external payment represents new cash. A checkout starts once the provider session is attached. The browser does not publish checkout. Checkout omits unconfirmed prices. A purchase uses the verified currency and total less authoritative tax and shipping. An explicit zero is valid. Do not infer tax from a catalogue price. A provider refund is a separate occurrence keyed by its refund ID. Wallet returns stay separate. Historical refunds without allocation evidence can remain unmeasurable. Check the original purchase before delivering a refund. Treat an unknown transport outcome as a reconciliation case.

The first clean page view and receipt share a campaign allowlist. A single approved manual label survives appended template IDs. Conflicting approved names are omitted. An unambiguous consented Google click can supply google/cpc when both UTM fields are absent. Click IDs never appear in GA4 event fields. A new consent choice does not recover previous clicks.

POST `/api/analytics/checkout` records optional observations in the GA4 outbox once per receipt, session and distinct parameter set. A matching current grant, authenticated owner, recent session and visible time are required. No private page or referrer, supplier details, monetary values or form fields are sent. The interval ends on a browser event or a context read and resets on visibility or consent changes. These signals have no bidding or revenue role.

- `view_item` records an available eBook, PDF or print selection. Background audio and edit price lookups are excluded.
- `print_quote_view` records a ready quote by print format, shipping tier and destination class (mainland Portugal or other). The server calculates offer version and deadline eligibility at observation time. Fulfilment uses the actual paid timestamp.
- `add_shipping_info` follows explicit shipping confirmation. Restored orders do not count as new selections or confirmations.
- `checkout_error` records the catalogue item and one of quote, quote_changed, recovery_mismatch or checkout. No provider message is accepted.

Use the outbox log field `withinSessionAttributionWindow` to distinguish requests delivered within 24 hours of session start. Reconcile later receipts separately. Keep the original client, session and occurrence time even for delayed sales or refunds. Transport success alone cannot establish online attribution.

For historical package purchases, read the recorded gross in integer cents. The original order and Stripe capture establish the amount paid. The issued KeyInvoice document establishes net and VAT. Verify owner, order, document identity and issuance, EUR, the captured gross after recorded discounts, and net plus VAT equal to gross. Subtract separately verified shipping once from invoice net. Report the resulting net item prices without inferring an item discount from VAT. Direct payments continue to use their captured Stripe allocation.

Historical package purchase and refund rows initially use an internal `awaiting_invoice` marker. The existing drain checks every five minutes for up to 24 hours without spending a delivery attempt while waiting. The original capture time, session and campaign remain fixed. Review `invoice_unavailable`, `invoice_mismatch` and `refund_allocation_unknown` separately. Full refunds use the reconciled original allocation. A partial refund with a taxed or shipping component needs explicit allocation evidence and is suppressed when it is unavailable. Never block settlement, grant credits again or replay an old transaction to repair reporting.

Sales under both billing systems use the WebApp outbox. Allowed server advertising sources are registration, generation request and completion, checkout and purchase. Require the original evidence and current matching consent for both purposes under the receipt lock. The production browser pixel stays off. Keep the cross-origin frame, no-referrer policy, canonical path allowlist and separate first and latest campaigns.

## Verification and release

Use Node 24.18.1. Run the existing isolated Playwright suite, then run only the analytics audit mobile test in the isolated runner with RUN_ANALYTICS_NETWORK_AUDIT=1 and the approved audit stream. The network audit allows only synthetic activity. Use the dedicated audit secret with npm run ga4:smoke. Check the export for the canonical landing, session start, checkout and one purchase per eligible transaction. A successful HTTP response alone is insufficient.

For the commerce drain integration test set MARKETING_TEST_DATABASE_URL to a **dedicated disposable** PostgreSQL database named marketing_test at 127.0.0.1 on an explicit non-default port with the current WebApp schema. Do not share it with another service. The test mocks outbound requests.

Cloud Build snapshots the current single serving revision and a digest of effective settings, bindings and billing mode. It checks again before staging with no traffic. The guard checks the candidate SHA and settings before explicit promotion, and the serving revision after promotion. Missing settings, a traffic split, unexpected revision or configuration changes stop promotion. Keep all activation times and historical exclusions intact. Review secret version aliases separately when rotating credentials. Use the containment and rollback procedure in [privacy release](privacy-release.md). Run the Admin reconciliation daily and recheck late exports at 24 and 48 hours and D+4. No automatic replay or bidding changes.

### Measurement rollout and rollback

1. Review the generated WebApp migration `0064_story_ads_evidence` and its journal after 0063. Apply it only with separate authorization, before the new WebApp handles any story requests. Verify the nullable column. Leave it in place during rollback. SGW's completion payload is unchanged.
2. Run the disposable tests and check the candidate at zero traffic. Block promotion on privacy leakage, duplicate grants, missing eligible sessions, destination drift or changed activation settings. Keep the production browser pixel and GA4 Enhanced Measurement off. Preserve the existing growth gate. Promote the WebApp as a single revision, including the scheduled drains. Avoid overlapping old and new consumers.
3. Before rollback check for awaiting-invoice rows, pending auth events, remaining run evidence and queued story completions. A previous worker cannot interpret all these rows. Use a rollback build retaining the compatible drain or finish eligible work with the compatible worker before restoring an earlier consumer. For an urgent privacy stop use the [containment procedure](privacy-release.md), hold incompatible work and keep operational publishing available. Do not replay, reset attempts, change cutoffs or reactivate legacy billing.
4. At 24 hours, 48 hours and D+4 reconcile distinct eligible registrations, sessions, transactions, refunds and runs against outbox outcomes, GA4 exports and Ads Manager receipts. Separate consent suppressions, pending evidence, uncertain submissions, duplicates and unmatched actions. Compare the effective flags and cutoffs with the pre-release snapshot.
