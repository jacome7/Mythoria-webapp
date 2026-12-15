# Paid print orders and customer proofs

## Euro checkout and cancellation

For the euro version, use the [direct payments runbook](../../docs/DIRECT_PAYMENTS.md) and [cancellation procedure](#cancellation-before-printing). The credit amounts in the dated production notes describe the earlier checkout. They do not determine the price or refund of a direct order.

## Production release on 2026-11-25

The premium square hardcover is open to eligible published editions under the manual approval `manual:premium-square-hardcover-2026-11-25`. The live default is **None (manual fulfillment)**. The active rates are 22 credits for the first copy, 18 for each additional copy, and 5 per order for shipping. One copy costs 27 credits and two cost 45, with no chapter surcharge. The generic options endpoint continues to report A5 availability. The signed-in, story-specific endpoint checks the purchaser's access and the published square edition.

Cloud Run sent all WebApp traffic to `mythoria-webapp-premium-5506bb18`. The matching Admin, SGW and Notification Engine revisions were serving production traffic. The `paid-print-proof-reconcile` job ran every five minutes, with successful requests to the live WebApp revision. The WebApp revision had no `LULU_*` runtime configuration. The approval, price, default and worker checks were read-only. An authenticated order and physical delivery were outside this verification.

## Staff workflow

### Purchaser access

Customers open **View print order** after checkout or find **Print orders** in **My Stories** and the account menu. Both navigation links appear when the signed-in customer has at least one purchase in their order history, regardless of its status. The private page at `/{locale}/print-orders/{printRequestId}` shows the order reference, book, copies, delivery address recorded for the purchase, progress, and carrier tracking when available. Sign in with the account used to pay. Shipping a gift to another person does not grant that person access to the order.

The proof email includes the cover and interior as attachments, or private links for larger files. The purchaser can return to the order to open the current version after an email download link expires. The proof page distinguishes the illustrated bookâ€™s source page count from any blank page Lulu adds for binding. Purchasers can intentionally approve the current proof or report a problem after signing in. The order page shows the deadline in the purchaser's local time. Customers can also reply to the email. Opening an order or PDF never submits a book to Lulu.

The private views use `GET /api/print-orders` and `GET /api/print-orders/{id}`. They check the signed-in purchaser against the fulfillment, request and payment ledger. `GET /api/print-orders/availability` uses the same ownership and payment check and returns only whether the purchaser has orders. `GET /api/print-orders/{id}/proof/{version}/{kind}` repeats the ownership and current-proof checks before redirecting to a five-minute, generation-pinned PDF URL. The supported file kinds are `interior` and `cover`. `POST /api/print-orders/{id}/review` checks the same purchase and records a version-pinned decision. Customer responses and signed proof URLs bypass the applicationâ€™s offline cache.

The OIDC-protected Admin print command `getSupportPrintOrder` reuses the paid-order, status, proof and tracking rules for individual support requests. It requires `purchaserEmail` and an exact `orderReference` from the purchaser's email or account. It checks the address saved at checkout and requires a unique match. The response includes status, proof availability, tracking and the canonical signed-in order page in the saved order locale.

Roll out the proof renderer changes before the WebApp worker that consumes them. Make the purchaser page available before sending the new order link. The paid-proof email request opts into the localized message with `purchaserOrderPageAvailable`. Its existing order/version delivery identity is preserved across retries.

### Manager steps

Open **Tickets â†’ Print fulfillment settings** in Admin to set the default provider, maximum landed EUR per copy, hardcover credit price, customer review window, and automatic Lulu release. The initial provider is **None (manual fulfillment)**. The default selects the production profile for new orders. A physical print purchase pays Mythoria with credits. A Lulu job can incur a separate supplier charge under Mythoriaâ€™s Lulu account settings.

1. The paid order appears on a print-request ticket. The purchaser receives the checkout receipt and later receives the interior PDF and wraparound cover once ready. For oversized pairs the proof email includes private download links. The configured Reply-To mailbox receives customer replies.
2. Wait for signed-in approval of the current version or for its review window to end. Check the reply mailbox using the order reference before manual dispatch. Place the ticket on hold if there is a concern. Record the correction, prepare a revised proof, and check that the new version has been sent. For a proposed shipping-address correction, obtain customer confirmation and record the corrected details on the held ticket.
3. For a manual order, dispatch the reviewed pair to the printer from the linked ticket. In an approved Lulu environment, choose **Prepare for Lulu** on an individual ticket to prepare its supplier-specific cover and interior. Review the replacement proof, binding, copy count, shipping service, and total supplier quote.
4. **Submit to Lulu** releases the current version when staff release is needed. Check the inbox and confirm the displayed amount. A hold, changed quote, excessive cost per copy, failed QA, or missing proof delivery prevents release. Ticket resolution is a separate staff action.
5. If a supplier call times out, reconcile the existing job and line references. Check the Developer Portal before considering any replacement. An unpaid supplier order can still exist. A manufacturing error or carrier delay needs investigation. Retain identifiers, actual costs, dates, tracking details and photos for supplier claims. Confirm cancellation and refund status separately with Lulu. Track the claims deadline from the shipment date.

### Cancellation before printing

A purchaser can request cancellation from the authenticated order page. The request creates a durable hold and appears in the Admin queue. The page shows the original total and offers support links with the order reference. Purchaser-facing updates omit staff notes.

On the linked print ticket, use **Cancel before printing** and enter a reason. The command records the actor and reason, closes fulfillment, clears preparation leases and prevents later dispatch. Manual and Lulu reservations compete with cancellation for the same fulfillment row. A reservation, uncertain supplier response or existing vendor job requires supplier follow-up. Closing a ticket does not change fulfillment.

The original credit debit determines the legacy refund. Before the opening journal it returns to the credit balance. After conversion it returns to the euro wallet at the opening-journal rate of â‚¬1 per credit. Direct payment cancellation releases the wallet portion and queues the outstanding external charge for the direct-payments refund worker. A payment with an already pending refund needs reconciliation before the terminal command can proceed. Review a failed external refund from **Revenue â†’ Direct payments**. Repeating the cancellation keeps the original operator, reason and refund reservation.

The print reconciliation worker delivers the five-language cancellation confirmation through Notification Engine. The confirmation links to order details, where refund progress stays visible even after settlement. Deploy the Notification Engine endpoint before WebApp and use an isolated database and mock payment provider for validation.

### Customer delivery choice

Normal uses the least expensive tracked service. Faster uses tracked Lulu `GROUND`. The additional price comes from the active `printedFasterDelivery` record under Admin â†’ Services. Migration `0058_printed_faster_delivery` seeds 9 credits once per order and updates the shipping FAQs in all five locales. The existing base delivery charge still applies. Mythoria covers differences between the credit surcharge and Luluâ€™s actual shipping premium.

The authenticated `POST /api/print-requests/options` checks the saved address, book, copies and destination with Lulu. Lulu requires the phone number for the cost calculation. The check omits names, email and tax IDs. The A5 page count is provisional until the PDF is rendered. The upgrade requires a higher-priced tracked Ground quote within the configured maximum total per copy including tax. If both estimates exist, Ground must improve the delivery window. A missing quote, inactive fee or manual provider leaves Normal available.

Checkout rechecks the fee, total and supplier availability before reserving a Faster order. An existing intent recovers its saved `printingOptions.deliveryPriority` and `fasterDeliveryCredits`. Older orders default to Normal at zero extra credits. The receipt, proof, order page, Admin ticket and support lookup use the saved choice. The review period and production schedule apply to both options.

Preparation checks the final page count. Release rechecks the current service, cost ceiling, proof and holds. Faster orders require Ground even when another service is faster. If Ground ceases to qualify, the order pauses for review. Check the original ticket and resolve delivery with the purchaser before making a change. Staff can still upgrade Normal orders at Mythoriaâ€™s expense. Luluâ€™s estimated arrival includes production and transit.

### Customer inbox requests

The Admin OIDC print command `recordProofReply` checks the linked ticket, paid purchaser and proof version before acting on mailbox metadata reported by the Ops Center. Proof replies must refer to the current emailed version and arrive after it was sent. Cancellation and address requests can place an order on hold before the proof is ready when they arrive after purchase. The hold and its replay receipt commit together. Existing holds retain their reason, and retries of the same message retain the original result after a manager clears the hold or revises the proof.

Ticket evidence distinguishes a customer approval from an operator's release decision. A report that conflicts with the current proof, identity or fulfillment state goes to staff triage. The operator keeps responsibility for checking the inbox, resolving holds, confirming a release and handling requests after dispatch.

### Timed review and automatic Lulu release

The default review window is 24 elapsed hours. Admin can set it to 1â€“168 hours. WebApp saves the chosen duration for the version when it initiates proof delivery. The clock starts when Notification Engine durably confirms that version was sent. A pending, failed or uncertain send has no deadline. Reconciliation of a previously uncertain send starts the full window when delivery is confirmed. Duplicate responses reuse the original confirmation time. Repeated definite delivery failures pause preparation for staff investigation. Requeuing afterward creates a fresh version. A revised proof preserves the earlier review and starts a new window on confirmation of the new version. If a historical paid proof was emailed without durable review evidence, revise it and establish a new review window before release. A square edition stays pinned to its published manifest.

An authenticated approval applies to the current version and its exact generation-pinned files. A signed-in problem report places a pre-submission order on hold and stops automation. File disputes require a new proof version before clearing the hold. A report that arrives after supplier reservation is urgent staff follow-up. An old-version report is retained for triage. Admin may resolve either alert without clearing any fulfillment hold. An inbox approval is evidence for staff review. Use the signed-in order page for an immediate pre-submission hold.

A reservation based on review expiry pauses for staff when the purchaserâ€™s frozen proof address matches the current account address and the account carries a hard or soft bounce flag. The flag may be stale, including after an account email change. Review the mailbox evidence to identify which message bounced. A signed-in approval of the current proof provides separate evidence that the purchaser could review it.

The initial provider is **None**. Selecting **Lulu** defaults new paid purchases to automatic release, with an explicit pause available in Print fulfillment settings. Before selecting Lulu for unattended fulfillment, confirm the intended Lulu Developer Portal account has a saved payment method with Auto Pay enabled, the supported products and markets have been qualified, and the per-copy ceiling is set. Lulu charges the account's saved card under its billing settings. [Lulu automatic payments](https://help.api.lulu.com/en/support/solutions/articles/64000293838-how-do-i-set-up-automatic-payment-fulfillment-for-my-api-orders-)

Lulu can briefly report `UNPAID` as part of the normal job lifecycle. The worker keeps the job reference and waits for Lulu updates. Investigate an unpaid job if it remains unpaid beyond the account's normal payment cycle, including any scheduled batch interval. Follow up on an explicit payment failure or rejection using the existing job in Lulu. [Lulu Print API status reference](https://lulu.apidocumentation.com/), [Lulu scheduled batch payments](https://help.api.lulu.com/en/support/solutions/articles/64000311553-how-do-i-set-up-scheduled-batch-payments-)

The checkout records whether the purchaser's order uses automatic release. The worker may reserve an eligible paid Lulu order after authenticated approval or deadline expiry. Lulu orders without this checkout policy and staff shipments require staff release. Local partners follow the separate global switch described below. A global pause blocks new automatic reservations and keeps the schedules for eligible orders when resumed, including for proofs sent while paused.

Before reservation, the worker verifies payment ownership, proof identity, supplier file validation, destination, holds, current shipping and the landed EUR cost. For the default service, the worker accepts current prices and arrival estimates within the per-copy ceiling and uses the cheapest available tracked service if the original service disappears. A staff-selected shipping upgrade needs staff confirmation. Missing tracked service, material address changes and prices above the ceiling need staff review. The shipping refresh uses the same destination, files, product, currency and copies. The purchaser's credit cost stays fixed.

Both release paths persist the same supplier reference before calling Lulu. Transient errors before the job request retry automatically. An ambiguous create result, such as a timeout while posting the job, is reconciled by the persisted reference before further action.

## Configuration and deployment order

- Provision a dedicated private Cloud Storage bucket, separate from public story assets. Configure the same `PRINT_PROOF_BUCKET` on SGW and WebApp. Give SGW object creation and read access, and WebApp and Notification Engine read access. Configure WebAppâ€™s signing identity with the ability to sign GCS download URLs. Restrict support access and apply the organizationâ€™s retention policy to both proof files and attachment snapshots in the email delivery ledger.
- Deploy Notification Engineâ€™s proof endpoint, SGWâ€™s authenticated order-proof renderer and its native print dependencies, and the ticket-aware Admin service before switching paid checkout to the new code. Apply the WebApp-owned additive Drizzle migration using its normal reviewed migration procedure. Keep unrelated working-tree changes out of release artifacts.
- Deploy the SGW renderer that accepts and echoes `coverPageCount` for A5 and Square before the WebApp. Use **Prepare proof and quote** on an unreleased legacy ticket if the current pair lacks validation or its A5 cover predates an added supplier blank. The worker gives the replacement a new proof version and private file pair. Orders already submitted or awaiting reconciliation keep their supplier references.
- Stage the Admin revision first. Existing WebApp traffic continues using the legacy ticket endpoint. The new WebApp posts to `/api/tickets/paid-print` with `fulfillmentVersion: 1` and verifies the returned print request reference before charging credits. Set Adminâ€™s `PRINT_INTERNAL_AUDIENCE` at the WebApp cutover when the command API is available.
- Configure `PRINT_INTERNAL_AUDIENCE` identically on Admin and WebApp. Set WebAppâ€™s `PRINT_ADMIN_SERVICE_ACCOUNT` and `PRINT_SCHEDULER_SERVICE_ACCOUNT` to the respective caller identities. The WebApp, SGW, Admin and Notification Engine service URLs and service API keys must match the target environment. Configure the print variables on the target Cloud Run services. WebApp Cloud Build preserves those runtime values.
- Checkout requires the private proof bucket, both service accounts, the internal audience and service API keys before it can accept payment. Configure the services, apply migration `0052_print_fulfillment` and enable the proof worker before directing purchases to the new revision.
- Create the proof worker schedule using WebAppâ€™s `scripts/setup-print-scheduler.ps1` with project, region, WebApp URL, audience, and scheduler identity. Use `-WhatIf` to preview. It posts to `/api/internal/print/jobs/reconcile` every five minutes. Allow the scheduler identity to invoke the endpoint. Verify one synthetic manual checkout produces one ticket, one debit, one receipt and one proof email. The scheduler processes proof preparation, pending receipts, opted-in Lulu releases and supplier reconciliation.
- Apply the additive WebApp migration `0057_print_proof_reviews` and deploy the Notification Engine proof confirmation and checkout receipt endpoints before enabling the new WebApp worker. Verify the approved review and expiry paths with supplier mocks. Keep the provider at **None** or explicitly pause automatic release through deployment and initial validation. A migrated setting already selecting Lulu receives the new enabled default.
- For Lulu, set `LULU_PRINT_ENVIRONMENT` to `sandbox` or `production`, the matching `LULU_PRINT_CLIENT_KEY`, `LULU_PRINT_CONTACT_EMAIL`, and bind `LULU_PRINT_CLIENT_SECRET` via Cloud Run Secret Manager (`LULU_PRINT_CLIENT_SECRET:latest`) or `.env.local` for local sandbox testing. Sandbox requires its own key and separate secret. Configure one environment per deployment/database to keep jobs, proof URLs and webhook signatures isolated.
- Set `LULU_PAPERBACK_POD_PACKAGE_ID` to `0583X0827.FC.PRE.PB.080CW444.MXX` (32â€“800 interior pages) and `LULU_HARDCOVER_POD_PACKAGE_ID` to `0583X0827.FC.PRE.CW.080CW444.MXX` (24â€“800). Both are A5, Premium Color, matte, coated white stock. Set a positive inclusive EUR-per-copy ceiling. Activate `printedHardCover` in credit pricing only after setting the customer price. Keep the default **None** until operations chooses Lulu.
- Register the environmentâ€™s HTTPS WebApp callback at `/api/print/lulu/webhook` for `PRINT_JOB_STATUS_CHANGED` via the Lulu Webhooks API (`POST /webhooks/`, `GET /webhooks/`, `PATCH /webhooks/{id}/`). `ensureConfiguredLuluWebhook()` automatically registers and re-activates the subscription from `POST /api/internal/print/jobs/reconcile` and `submitPrintOrder`, or run `npx tsx scripts/register-lulu-webhook.ts` to trigger it manually. Verify webhook activity, failed submissions, overdue proofs, email delivery outcomes, rejected files, pending supplier payments and uncertain orders. Reconcile missed updates against the supplier job details.
- Before enabling production release, exercise the synthetic sandbox lifecycle. Obtain approval to order a physical paperback and casewrap proof. Check pagination, gutters, bleed, color, spine and hinges, packing slip, return address, tracked shipping, landed cost and delivery time. Confirm supplier payment mode, billing, privacy terms and retention with operations.

## Premium square hardcover

The premium edition uses the existing hardcover credit rate, extra-copy rate and shipping rate without a chapter surcharge. New editions have 33 interior pages, including the localized Mythoria invitation on page 33. Published 32-page editions and already paid orders keep their original pagination. **None** selects manual production for new square orders, and **Lulu** selects automated supplier preparation. A5 hardcover still requires the Lulu default.

Keep `PREMIUM_SQUARE_PRINT_APPROVAL` unset until the owner approves the delivered physical proof for the 33-page format. Retain the edition revision, interior and cover digests, physical copy reference, decision and date. For a Lulu approval, also record the target environment, package, normalized page count and cover dimensions. Check that page 33 prints on the right, record any added blank leaves and confirm the exact count reported by the normalization API for the square package. [Lulu interior formatting guide](https://help.lulu.com/en/support/solutions/articles/64000255590-interior-formatting-the-basics)

Open a staff proof from the published premium edition in Admin. Enter the staff shipping address and create the ticket. The WebApp reserves one copy per story and revision, without debiting credits or emailing the customer. Open the ticket to review and release the prepared manual proof or choose **Prepare for Lulu** to obtain the validated supplier files and quote. This flow works while public checkout is closed. The WebApp link uses `/api/tickets/staff-print` and persists the acknowledged ticket ID before preparation.

On 2026-11-25, the owner approved the physical square hardcover proof of _Bea e o Macaco no Nariz_ and approved accepting customer orders with manual fulfillment. The story reference is `e73bf537-a17a-4721-9c72-048fbd385c97`. The physical copy reference, edition revision and PDF digests were unconfirmed at sign-off. Lulu validation remains a separate approval.

To activate that approval, set the WebApp runtime variable `PREMIUM_SQUARE_PRINT_APPROVAL=manual:premium-square-hardcover-2026-11-25` with **None** selected in **Tickets â†’ Print fulfillment settings**. Before opening checkout, deploy the compatible services, verify the paid-print worker, and confirm active `printedHardCover`, `extraBookCopy` and `shippingCost` rates. Set the hardcover rate to the approved customer price in Admin. Manual orders use the linked ticket for staff dispatch.

Keep **None** as the provider during the Lulu pilot. Qualify the 8.5 Ã— 8.5 in casewrap package `0850X0850.FC.PRE.CW.080CW444.MXX` in `LULU_PREMIUM_SQUARE_POD_PACKAGE_ID`. Record authorization for one staff proof with `LULU_PREMIUM_SQUARE_STAFF_PROOF_APPROVAL=<environment>:<pilot-record>`. Use a synthetic edition and a staff delivery address. Release one copy explicitly on the ticket, pay per job in the Lulu portal and retain the physical proof evidence. Close the staff pilot by removing its approval when the proof is complete.

For customer release after the physical proof, set `PREMIUM_SQUARE_PRINT_APPROVAL` to `production:<approval-record>` or `sandbox:<approval-record>` for the matching environment. Set `LULU_PREMIUM_SQUARE_CUSTOMER_COUNTRIES` to comma-separated uppercase ISO country codes for active, qualified markets. An unset, blank or malformed list closes customer Lulu preparation and release. Validate tracked quotes, including tax and multiple copies, against the configured landed EUR ceiling in each current market (PT, ES, FR, DE, IE, IT, NL, BE, GB). The customer continues to pay with Mythoria credits. Eligible paid square orders can use automatic release and Lulu Auto Pay. The webhook URL defaults to `NEXT_PUBLIC_BASE_URL`; set `LULU_WEBHOOK_BASE_URL` only when the environment requires a different public HTTPS origin.

Checkout freezes the current published private manifest by key, generation, SHA-256 and interior page count. Lulu preparation validates the pinned interior before sizing the cover and quoting. It accepts an unchanged page count or one supplier-added blank page for a 33-page edition. The worker checks the final pair's geometry and hashes, validates the cover and emails that exact pair or private links. An unexpected page count, package, address or shipping service needs staff review. For staff release, check the inbox, review the current proof and confirm the landed quote before using **Release square order to Lulu**. Eligible paid Square orders follow the same timed review and release rules as A5.

Place the ticket on hold before binding a correction. Publish the corrected immutable manifest as a direct successor of the ticketâ€™s edition with the same page count. Enter the new revision ID and reason on the ticket. The order records its previous edition, proof, quote, actor and reason, and advances the proof version. Clearing the hold queues the replacement pair and email without charging again. A shipping-only correction keeps the frozen edition and also advances the proof version. Investigate an uncertain or submitted job through reconciliation before handling a cancellation or replacement.

## Order recovery and address preflight

The customer checkout saves an opaque attempt ID in the tab before submitting. The signed-in purchaser can recover the original order after reloading. WebApp links the ticket before the one-time debit. Admin creation uses a separate intent and preserves one proof per published square revision. An intentional additional shipment gets its own order and ticket.

Square Lulu preparation checks shipping against the frozen editionâ€™s page count before rendering. A5 checks after initial pagination. Both formats pin and verify the source interior, then use Luluâ€™s accepted page count for cover dimensions and the final shipping quote. A supplier-added blank on an odd interior is recorded with the proof. The source PDF stays unchanged. The worker saves validation references for each file and resumes pending validation after a retry. The pair is ready only after QA, both supplier validations and a matching quote. Paid orders also require confirmed proof delivery.

Material address changes hold the order before proof email or supplier submission. Whitespace differences and changes of case in city, country or subdivision alone are accepted. A manager sees the proposed address fields on the held ticket. Saving a confirmed correction advances the proof version, invalidates the quote and preserves the purchaserâ€™s address book. Clear the hold to queue the replacement proof. Newly eligible ticket-linked orders and provider switches on unheld orders queue automatically.

## Shipping address review

The paid checkout returns HTTP 400 with `shipping_address_review_required` before creating a new order if the street line matches the recipient or account name and the second address line is present. The checkout opens the saved address for correction. Editing that address updates the profile for future purchases. For an existing order, confirm the address with the customer and correct the order's shipping address separately in its Admin ticket.

## Rollback and existing orders

Clear `LULU_PREMIUM_SQUARE_CUSTOMER_COUNTRIES` to pause new customer Lulu releases while **None** keeps manual sales open. To close new square checkout as well, remove `PREMIUM_SQUARE_PRINT_APPROVAL`. Preserve the paid-print worker, private buckets and Lulu environment required by existing tickets. A material change to the stock, binding, template geometry or renderer requires a new physical sign-off before reopening sales.

Disable **Automatic Lulu release** to pause new automatic submission reservations. Switch the default to None to prepare new orders for manual production. Continue processing paid proofs, monitoring the reply inbox and reconciling submitted or uncertain jobs. Keep the immutable file pair available while a supplier may still fetch it. Legacy tickets lacking a verified paid-order link require the original manual workflow. Never attach the latest story-level PDFs to a new-format paid order.

Keep the WebApp command API and proof worker available for paid tickets through rollback. An older checkout tab receives a reload prompt when its request format is retired. New checkout tabs submit and recover through `POST /api/print-requests/checkout`. New Admin forms use `createAdminOrderV2` with a required intent ID. Those entry points only exist on the compatible WebApp. When it is restored, already reserved intents can still recover.

## Printing costs

The reconciliation worker records Lulu's tax-exclusive job price and original currency for production orders. Use migration `0055_print_fulfillment_costs` before releasing the worker or the Admin Printing Costs dashboard. EUR jobs retain their native value. For other currencies the worker uses the ECB reference rate on or before the UTC Lulu job date. Missing prices and conversions are retried and shown separately in Admin. Manual and sandbox orders carry no recorded Lulu production cost. The worker can backfill older production jobs when their order identity and price are available.

## Lulu packing slip references

Apply migration `0056_lulu_packing_slip_order_ids` before deploying the WebApp change. New Lulu submissions use the same eight-character order number as the proof email, with `-1` appended for the line item. The WebApp stores that reference before submission so webhooks and polling can recover an uncertain create. Existing Lulu jobs continue to reconcile by full request UUID. If two older print requests share a prefix, release through manual fulfillment to avoid submitting an ambiguous Lulu reference.

The Lulu Developer Portal setting to use Mythoria order and line item IDs controls what appears on the packing slip. After verifying the new reference in Lulu, enable it in **User Account â†’ Packing Slip Information**.

## Staged release of print request improvements

The working implementation separates editorial layout findings from safety defects. SGW attempts bounded spacing corrections and checks the resulting book. WebApp carries the findings and binds a manager's acceptance to the current proof and file identity; a replacement proof requires a fresh review. Missing content, corrupt files, unsafe margins, incorrect cover dimensions and unknown critical failures remain blocking. Layout acceptance does not replace purchaser approval. Admin's authenticated users can inspect the indicated PDF page, request an available automatic fix or accept an eligible layout. Cancellation remains a separate action with its reason and refund checks; expanding the collapsed form does not cancel the order.

An authenticated Admin user can assign an active local printer, preview the specifications, destination and proof files, and send the request after checking the support inbox and the current proof. The paid order must pass purchaser review (approval or expiration of its configured review period), holds and safety checks. Manual partner dispatch remains available. Automatic partner dispatch is a separate global setting, off by default. Enabling it requires confirmation that the support inbox is processing objections and holds; it can include already eligible backlog orders, not just future orders. Review that backlog before enabling it. An uncertain email outcome requires verification before retry. Supplier reservations prevent dispatch to both a partner and Lulu; paid Faster delivery retains Lulu Ground requirements.

### Internal print commands

Admin uses the authenticated order command API. All order mutations include the linked ticket and request IDs. `revise` requires the displayed version. `fixLayout` and `acceptLayout` also require the SHA-256 proof identity. A legacy sparse-only failure can use the prior runâ€™s frozen source for a new assessment. A failed safety check has no acceptance path.

`assignPrinter` saves the active recipient against the order. `previewPrinter` and `sendPrinter` share a version, subject and optional note. The manual send also requires a matching preview digest and inbox confirmation. Oversized pairs get short-lived preview links and fresh delivery links to the same pinned generations.

Use `verifyPrinter` with the current reservation ID. A confirmed send closes the attempt. For a genuinely missing delivery, check the mailbox and printer first. Only after the five-minute minimum wait can staff submit `retryPrinter` with the same reservation, a reason and explicit non-delivery confirmation. The engine retires unclaimed attempts and refuses retirement during sending. A cleared order requires a fresh preview and manual dispatch. The scheduler cannot retry it. For older reservations without a stored recipient, Notification Engine must find exactly one original delivery event. A missing or ambiguous record requires investigation. Never infer the original recipient from the printerâ€™s current contact information.

### Service handoff

The [WebApp command contract](#internal-print-commands) defines versioned actions and recovery. The [Admin operations guide](https://github.com/jacome7/mythoria_admin/blob/master/docs/print-fulfillment.md) covers the ticket controls. The [workflow renderer regression](https://github.com/mythoria-pt/story-generation-workflow/blob/master/scripts/test-order-proof-renderer.ts) uses synthetic files only. The [Notification Engine API](https://github.com/mythoria-pt/notification-engine/blob/master/docs/api-reference.md) defines delivery lookup and retirement.

Automatic dispatch uses the existing five-minute reconciliation schedule and approval hook. It requires the authenticated Admin ticket check at `POST /api/tickets/print-dispatch-eligibility` and the independent WebApp setting. A missing ticket response must prevent dispatch. The existing Admin and Notification Engine credentials are used. No new secrets or scheduler jobs are required.

### Local verification on 15 December 2026

| Service | Passing tests | Additional checks |
| --- | ---: | --- |
| WebApp | 2,948 | 309 suites with all opt-in databases isolated. Rehearsed the additive 0063 SQL on PostgreSQL 16. Raced approval and dispatch, verified recovery and payment protections. |
| Admin | 650 | 636 Windows tests and 14 socket-only WSL PostgreSQL tests. Checked the ticket in Chromium at 390 and 1280 pixels, including keyboard cancellation. |
| Story Generation Workflow | 863 | Real Chromium and Ghostscript corrected a synthetic 34-page PDF with two lines on page 10 to 33 pages. Both local Lulu profiles preserved nine illustrations and used simulated 34-page cover dimensions. |
| Notification Engine | 290 | Isolated PostgreSQL delivery claims, lookup, retirement, legacy reservations and purchaser proof copy in five languages. |

The tests used synthetic orders, captured email and simulated supplier responses. They do not establish the status of an existing customer order or confirm supplier acceptance. Windows used the rendererâ€™s fallback for asset inspection. Check a supplier proof with the deployed toolchain before enabling unattended dispatch.

### Release and rollback

1. Review the four service changes and their compatibility together. Run their focused tests and quality gates, including WebApp locale parity. Use synthetic orders, files and addresses; never use the live ticket as a test fixture.
2. Rehearse WebApp migration `0063_print_request_improvements` and the complete proof, warning acceptance, review, manual dispatch, optional automatic dispatch, cancellation and retry paths on an isolated disposable database with mock services. Do not run fixtures against the production-shared development database. Verify the migration journal and snapshot and take a backup before any authorized production migration.
3. After approval, back up Cloud SQL and verify the backup completed. Apply only the reviewed WebApp 0063 migration through the service migration runner. Pause staff dispatch while promoting Notification Engine, SGW, WebApp and Admin in order. Verify their contracts and private proof access. Keep automatic partner release off; confirm worker, inbox, holds and delivery reconciliation before any separately authorized activation. No production migration, deployment, supplier email or live-order action is authorized by this runbook alone.
4. After release approval and successful promotion, reload ticket 29440114 and verify payment, current proof, holds, prior mail and supplier reservations. If still blocked only by the legacy sparse ending, use **Fix automatically** once on the same paid ticket. Confirm a single final proof delivery and a new review deadline, or leave any unresolved editorial decision to the manager. Do not start another checkout, duplicate the ticket or bypass a safety check.

To pause, disable automatic partner release and automatic Lulu release as appropriate, and retain the compatible command API, proof worker, private files and reconciliation for existing paid orders and uncertain sends. Continue monitoring the inbox and holds. Reconcile any reserved or uncertain supplier dispatch before retrying or changing providers. Do not drop migration 0063 or revert to code that cannot safely process existing orders without a reviewed recovery plan.

## Verification

Run each service's tests, typecheck, lint and build from that service directory. Run WebApp locale parity as well. The five-language Notification Engine tests render the confirmation and revised-proof subjects and check both attachment and link delivery.

The optional WebApp PostgreSQL concurrency suite covers duplicate checkout and simultaneous release. Leave `PRINT_TEST_DATABASE_URL` unset in the production-connected local workspace. Use mocked order tests here. Supplier sandbox checks use synthetic print files and recipient data.

See the [sandbox smoke instructions](lulu-sandbox.md) for synthetic supplier verification, including recovery of an uncertain sandbox create. Mocked checks cover dispatch control and request boundaries. Use physical proofs and the intended Lulu account to verify print output and supplier payment settings.

[Official Lulu API and environment contracts](https://api.lulu.com/docs/)
