# Legacy credit orders and payment history

The current purchase and balance contract is the [direct-payment runbook](../../../docs/DIRECT_PAYMENTS.md). The sections below document legacy payment history and the original cart for troubleshooting saved links and callbacks. Do not use these old prices or routes for new commerce. Current APIs return integer euro cents and separate gift and edit counts.

## Overview

Before 15 December 2026 Mythoria used a credit-based economy for paid services such as e-books, printed books, audiobook generation, and AI-assisted editing. Credits are purchased in bundles and spent when users trigger billable actions.

## End-User Experience

### Pricing & Credit Bundles

- Users visit the Pricing page to compare service costs and credit bundles.
- Each bundle highlights the best value, while FAQ sections clarify common questions.

### Buying Credits

- The Buy Credits page opens a cart experience where users can add or remove bundles, view subtotal/VAT/total, and redeem promo codes.
- Promotion codes can add bonus credits to the user's balance; they do not currently change cart pricing.
- Stripe Hosted Checkout is the only customer-facing checkout path for cards, wallets, MB WAY, billing details, tax ID collection, and automatic tax.
- Public credit prices remain EUR tax-inclusive. Stripe remains the payment source of truth; KeyInvoice is the fiscal document source of truth when `KEYINVOICE_ENABLED=true` and `KEYINVOICE_DRAFT_ONLY=false`.
- After a verified Stripe payment completes, Mythoria issues a KeyInvoice `Fatura-Recibo` (`DocType=34`) for the completed credit order. VAT identity is resolved from Stripe Checkout tax IDs first, then from the author's saved profile VAT/NIF, and valid values issue the document to the corresponding KeyInvoice customer. If neither source has a valid VAT/NIF, the document is issued as final consumer (`Consumidor Final`) and Mythoria records the Portuguese final-consumer NIF convention `999999990` locally. Local/ngrok testing should use `KEYINVOICE_DRAFT_ONLY=true`, which prepares a local draft payload and does not call KeyInvoice `insertDocument`.

### Credit Usage

- When a paid action is triggered, the system checks the credit balance and blocks the action if credits are insufficient.
- Successful actions immediately deduct credits and update the visible balance.

## Implementation Details

### Pricing & Marketing Surfaces

- Pricing data is loaded from `/api/pricing/services` and `/api/pricing/credit-packages` and rendered in `src/app/[locale]/pricing/page.tsx` alongside FAQ content.
- Bundles and services are mapped to the `pricingService` and exposed by the `/api/pricing` endpoint for other screens.

### Checkout Flow

- `src/app/[locale]/buy-credits/page.tsx` manages the buy flow shell and handles querystring callbacks after Stripe redirects.
- `src/components/CartView.tsx` and `useCart` maintain cart state, subtotal, VAT, and total calculations.
- `src/components/PromotionCodeRedeemer.tsx` posts to `/api/codes/redeem` to validate promo codes and apply bonuses.
- `src/components/PaymentSelector.tsx` presents the single Stripe Checkout path with card, wallet, and MB WAY affordances.
- `POST /api/payments/stripe/checkout` requires a stable UUID `checkoutAttemptId` alongside `creditPackages` and optional `locale`/`analyticsContext`. It validates packages server-side and creates or reuses the same order and Stripe session for retries of that attempt. Reusing an attempt with a different cart returns a conflict. A new intentional checkout uses a new UUID.
- Referral association and the applicable rate are snapshotted before Stripe session creation. Changing an existing account association requires explicit prospective confirmation. Referral codes grant no customer discount or credit bonus.
- Stripe Checkout Sessions use automatic billing address collection, phone collection, tax ID collection, `automatic_tax`, and tax-inclusive EUR line items. Stripe only asks for address fields when needed for tax, payment method, or risk checks. Stripe invoice creation is disabled so KeyInvoice is the customer-facing fiscal document system.
- Stripe Checkout receives a locale mapped from the current Mythoria route locale, such as `fr-FR` to Stripe `fr`.
- `POST /api/payments/stripe/webhook` verifies Stripe signatures and fulfills completed Checkout Sessions. Credits are granted only from verified Stripe webhooks.
- `GET /api/payments/stripe/session` lets the Buy Credits page poll the local order after returning from Stripe while webhook fulfillment finalizes credits.

### Credit Ledger & Enforcement

- Credit balances are fetched from `/api/my-credits` and displayed through `src/components/CreditsDisplay.tsx`.
- Billable events verify pricing or route-level cost logic, check balances with `creditService.getAuthorCreditBalance`, and deduct credits with `creditService.deductCredits`.
- Stripe order creation stores pending `payment_orders`. Credit fulfillment, one referral commission per eligible order, and durable fiscal/email work commit in the same transaction. Commission uses Stripe's authoritative final `amount_total`; missing totals remain blocked. Verified provider events have a retryable inbox, and refunds/disputes append signed ledger adjustments.
- Stripe order metadata stores payment intent IDs, payment method type, Stripe tax totals, and customer details when Stripe provides them.
- `fiscal_documents`, `keyinvoice_customers`, and `fiscal_document_events` store KeyInvoice document identity, customer mapping, PDF storage path, retry state, and request/response audit events.
- `fiscalDocumentService.issueForCompletedStripeOrder` runs after credit fulfillment. In draft-only mode it records `draft_document_prepared` and marks the row `draft`. Otherwise KeyInvoice failures do not roll back completed payments or granted credits; the fiscal document is marked `failed` with `nextRetryAt` for `npm run keyinvoice:retry`. If the remote document was already created, retries resume readback/PDF storage without calling `insertDocument` again.
- KeyInvoice tax mapping uses Stripe's reported tax amount when it matches configured `KEYINVOICE_TAX_ID_BY_RATE_JSON`. If no mapping matches, the service uses the configured fallback tax id for 6%, per the current Mythoria v1 decision.
- Issued PDFs are stored in the private storage bucket and exposed through an authenticated download route, not a public object URL.
- Account deletion anonymizes the author and removes personal content while retaining financial records and the fiscal audit trail. See [referrals](../referrals.md) for retention, settlement and payout controls.

### Relevant API Endpoints

- `GET /api/pricing` and `GET /api/pricing/*` - pricing and package listings.
- `POST /api/payments/stripe/checkout` - create a Stripe Hosted Checkout Session for selected credit packages.
- `POST /api/payments/stripe/webhook` - verify Stripe signatures and fulfill completed Checkout Sessions.
- `GET /api/payments/stripe/session` - return the authenticated user's local order status after Stripe redirects back.
- `GET /api/payments/fiscal-documents/[documentId]/pdf` - stream an issued KeyInvoice PDF for the owning author.
- `POST /api/codes/redeem` - validate promo codes.
- `GET /api/my-credits` - credit balance and history.

```mermaid
flowchart TD
    PricingServices[/api/pricing/services] --> PricingPage
    PricingPackages[/api/pricing/credit-packages] --> PricingPage
    PricingPage --> BuyCredits
    BuyCredits --> CartView
    CartView --> StripeCheckout[/api/payments/stripe/checkout]
    StripeCheckout --> StripeHosted[Stripe Hosted Checkout]
    StripeHosted --> StripeWebhook[/api/payments/stripe/webhook]
    StripeWebhook --> Credits[Credit fulfillment]
    Credits --> KeyInvoice[KeyInvoice Fatura-Recibo]
    KeyInvoice --> FiscalPDF[Authenticated fiscal PDF download]
    PromoCodes[PromotionCodeRedeemer] -->|POST| CodesAPI[/api/codes/redeem]
```
