# Marketing measurement and release

## Business truth and privacy

WebApp migration 0062 adds nullable grant fields and a short-lived sign-up handoff. Rehearse on isolated PostgreSQL and verify the SQL and journal before a separately authorised migration. Admin owns the daily reporting cache in its backoffice database. Neither migration changes balances, historic outbox decisions or the direct payment switch.

The purpose of internal reporting is to measure service use, reconcile orders and understand unit economics. The proposed basis for limited internal analysis of existing operational records is legitimate interest under GDPR Article 6(1)(f). Before activation document the necessity and balancing assessment, including user expectations, objections and the impact on children. Do not extend the purpose to customer targeting. Keep access restricted to authorised service accounts and authenticated managers. Management views and job output contain aggregates only. Financial and account records follow the existing retention schedule. Do not create another customer history in the marketing cache.

Anonymous counters record UTC document requests by fixed surface. They contain no visitor identifiers and do not capture every client navigation. Historical broad categories stay broad. The privacy pause and the anonymous measurement switch override collection. Optional measurement requires consent. The signup cookie binds a random handoff for 30 minutes. Consumed evidence is restricted to 30 days. The GA client and session on an order are frozen. Suppression is final even after a later grant. Never repurpose a later login, another device or account history to repair a conversion.

## Payment contract

Only a confirmed positive external payment represents new cash. A checkout starts once the provider session is attached. The browser does not publish checkout. Checkout omits unconfirmed prices. A purchase uses the verified currency and total less authoritative tax and shipping. An explicit zero is valid. Do not infer tax from a catalogue price. A provider refund is a separate occurrence keyed by its refund ID. Wallet returns stay separate. Historical refunds without allocation evidence can remain unmeasurable. Check the original purchase before delivering a refund. Treat an unknown transport outcome as a reconciliation case.

Sales under both billing systems use the WebApp outbox. Allowed server advertising sources are registration, generation request and completion, checkout and purchase. Require the original evidence and current matching consent for both purposes under the receipt lock. The production browser pixel stays off. Keep the cross-origin frame, no-referrer policy, canonical path allowlist and separate first and latest campaigns.

## Verification and release

Use Node 24.18.1. Run the existing isolated Playwright suite, then run only the analytics audit mobile test in the isolated runner with RUN_ANALYTICS_NETWORK_AUDIT=1 and the approved audit stream. The network audit allows only synthetic activity. Use the dedicated audit secret with npm run ga4:smoke. Check the export for the canonical landing, session start, checkout and one purchase per eligible transaction. A successful HTTP response alone is insufficient.

For the commerce drain integration test set MARKETING_TEST_DATABASE_URL to a **dedicated disposable** PostgreSQL database named marketing_test at 127.0.0.1 on an explicit non-default port with the current WebApp schema. Do not share it with another service. The test mocks outbound requests.

Cloud Build snapshots the current single serving revision and a digest of effective settings, bindings and billing mode. It checks again before staging with no traffic. The guard checks the candidate SHA and settings before explicit promotion, and the serving revision after promotion. Missing settings, a traffic split, unexpected revision or configuration changes stop promotion. Keep all activation times and historical exclusions intact. Review secret version aliases separately when rotating credentials. Use the containment and rollback procedure in [privacy release](privacy-release.md). Run the Admin reconciliation daily and recheck late exports at 24 and 48 hours and D+4. No automatic replay or bidding changes.
