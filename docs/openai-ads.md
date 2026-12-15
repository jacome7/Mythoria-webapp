# OpenAI ChatGPT Ads conversion tracking

WebApp sends approved conversion events through the OpenAI Conversions API. The browser does not send advertising events. The database supplies business outcomes. Ads Manager attribution is a separate measurement.

[Conversions API](https://developers.openai.com/ads/conversions-api) · [Supported events](https://developers.openai.com/ads/supported-events)

## Eligibility

Delivery requires Analytics and Advertising consent at the original event, a matching receipt, and an active grant at send time. For checkout, the receipt, client and session, approved campaign, consent version and consent time are captured on the original payment order. The worker rechecks that grant before sending. Withdrawing consent stops delivery. A new grant applies to future activity. Missing original proof or a different device’s grant cannot make an earlier event eligible.

For generation, WebApp binds the matching receipt, grant and expiry to the accepted run. A matching original click can contribute its fingerprint and expiry. On successful workflow completion, the worker transfers valid evidence to the deduplicated `story_generated` row and clears the request copy in the same transaction. The lead can be delivered and scrubbed independently. Failed and compensated runs and expired or revoked evidence are cleared by the same drain. At dispatch, the worker rechecks the original grant and session under the receipt lock. The completion can carry a click reference only while the original click is still valid and the current receipt matches its fingerprint.

The outbound payload uses a hashed event ID and a hashed external ID, the Mythoria homepage as the source URL, and an optional matching `oppref` from the receipt. Auth paths, return URLs, IP, user agent, email and phone are excluded from delivery. The browser can capture `oppref` on approved acquisition pages when both consent choices permit it.

## Approved events

| Business event                    | OpenAI event               | Durable source                                                                       | Internal event ID         |
| --------------------------------- | -------------------------- | ------------------------------------------------------------------------------------ | ------------------------- |
| Account registered                | `registration_completed`   | The account registration transaction and its original signup receipt                 | `signup_<ClerkUserId>`    |
| Story submitted for generation    | `lead_created`             | The accepted generation request                                                      | `story_<runId>`           |
| Story generated                   | `story_generated` (custom) | The terminal completion from Story Generation Workflow and the original run evidence | `story_generated_<runId>` |
| External payment checkout started | `checkout_started`         | The first committed attachment of a legacy or direct Stripe Checkout Session         | `checkout_<orderId>`      |
| External payment captured         | `order_created`            | The verified Stripe settlement against the original order                            | `order_<orderId>`         |

Use the existing constructors in `src/lib/openai-ads/events.ts` and `enqueueAdConversion`. The outbox deduplicates by `(destination, dedupe_name, event_id)`. Purchase amounts use the external receipt in EUR cents. Wallet spending, gifts, and credit redemption create no purchase conversion. Manual MB WAY confirmations without original proof remain in business totals. Refunds are reconciled in the payment ledger and eligible GA4 reporting.

## Delivery and release

`POST /api/internal/analytics/drain` processes the outbox. The shared [privacy release controls](analytics/privacy-release.md) cover the feature switch, fresh UTC activation cutoff and runtime credential binding. Preserve both analytics activation timestamps during an unrelated deploy. Leave production delivery disabled while verifying a candidate. Exclude events before activation and any previously suppressed activity.

The worker validates payloads, claims pending rows, retries transient failures and removes temporary advertising context after delivery or terminal suppression. The checkout scrub clears `payment_orders.metadata.ads` once orders reach a terminal state or exceed the seven-day retention limit. Keep the approved event list and the matching-receipt checks in sync when changing a conversion point.

Apply the additive `0064_story_ads_evidence` WebApp migration before deploying. It adds a nullable run field without a backfill. Historical completion rows without original evidence cannot be sent by the new worker. Keep the activation cutoff and privacy flags when promoting an already approved candidate. To stop delivery, follow the shared privacy release controls. The additive column can remain during rollback.

## Verification

- Use a traffic-free instance and synthetic journeys with refusal, Analytics-only consent, both grants, withdrawal before send, and a second device on the same account.
- Run `src/lib/openai-ads/story-ads.integration.test.ts` with `STORY_ADS_TEST_DATABASE_URL` pointed at an empty `mythoria_story_ads_test` database on a disposable PostgreSQL cluster bound to `127.0.0.1`. The fixture applies the additive SQL, runs both lead-cleanup orderings, and mocks Ads transport.
- Inspect delivery state for each eligible event and compare the external send with the canonical record. A transport success records submission. Verify resulting attribution separately in Ads Manager.
- Report checkout, purchase and registration coverage alongside actual totals. Keep conversion-based bidding on hold until genuine eligible journeys reconcile and there are enough independent buyers.

```sql
SELECT dedupe_name,
       count(*) AS total,
       count(*) FILTER (WHERE delivered_at IS NOT NULL) AS submitted,
       count(*) FILTER (WHERE skipped_at IS NOT NULL) AS skipped
FROM ad_conversion_outbox
WHERE created_at > now() - interval '7 days'
GROUP BY dedupe_name
ORDER BY total DESC;
```

If pending rows accumulate, check the drain scheduler, privacy switches, cutoff and delivery credentials. Use the hashed event reference in `[AdConversionOutbox]` logs when reconciling individual events.
