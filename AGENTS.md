# Mythoria Web App – Agent Guide

For purchaser-only PDF recovery and existing paid attempts, see [the self-print download contract](docs/api-reference.md#self-print-pdf-recovery). A download reuses the saved run and never starts a new paid request.

For stable email event identities and accepted-versus-sent response handling, see [email delivery](docs/email-delivery.md) and its shared cutover runbook. Credit events require their durable payment/ledger IDs. Generation emails use a successful run ID; copied stories do not create that event. Notification Engine owns the new delivery schema.

## Purpose & Scope

This document is the single source of truth for agents working on the Mythoria web application. It describes how to set up the project, which quality checks must run before submitting work, and how to keep configuration and documentation in sync with the codebase.

## Technology Snapshot

- **Framework**: Next.js 16 (App Router, standalone output)
- **Language**: TypeScript 7 for standalone type checks, with TypeScript 6 for tooling that uses its JavaScript compiler API
- **Runtime**: Node.js 24.18.1 LTS (enforced through `package.json` engines, `.nvmrc`, `.node-version`, `.npmrc`, Dockerfile, and Cloud Build)
- **UI**: React 19, Tailwind CSS + DaisyUI, Next PWA integration
- **Internationalization**: `next-intl` with locale-specific route segments and JSON message bundles
- **Data Layer**: PostgreSQL via Drizzle ORM (schema in `src/db/schema`, SQL artifacts under `drizzle/`)
- **Testing & QA**: ESLint, TypeScript, Jest, Playwright, i18n parity scripts, Prettier

### Styling Best Practices

Following Next.js recommendations for CSS management:

- **Prefer Tailwind utility classes** for most styling needs (buttons, layouts, spacing, colors)
- **Use CSS Modules** (`*.module.css`) for component-specific custom styles when Tailwind utilities aren't sufficient
- **Avoid custom classes in `globals.css`** when working with client components and animations—CSS load order and specificity conflicts with Tailwind/DaisyUI can cause styles to not apply consistently
- **Use inline React styles** (`style` prop with `CSSProperties`) for dynamic animations and critical styles that must be guaranteed to apply (e.g., `ScrollFadeIn` component uses inline styles to avoid CSS loading issues)
- **Reserve `globals.css`** for truly global base styles (like font families) and theme customizations only

## Repository Layout Highlights

- `src/app` – App Router entry points (server components by default, locale-prefixed routes, offline fallbacks)
- `src/components` – Reusable UI building blocks (`'use client'` when interactivity is required)
- `src/lib` – Server-side utilities (authentication, analytics, workflow clients, pub/sub helpers, manifest helpers)
- `src/utils` – Pure utility helpers and co-located unit tests
- `src/db` – Drizzle schema, services, and database scripts (migrate/reset/seed)
- `src/messages` – Locale-specific translation bundles (JSON namespaces per feature)
- `src/types` – Shared TypeScript types and the auto-generated `translation-keys.d.ts`
- `scripts` – Tooling for env validation, i18n maintenance, and deployment support
- `docs` – High-level product and architecture documentation

## Local Environment Setup

1. Use Node.js 24.18.1 LTS (`nvm use` reads `.nvmrc`) and install dependencies with `npm install`.
2. Copy environment variables into `.env.local` (see **Environment Variables** below) and keep them aligned with `env.manifest.ts`.
3. Validate the configuration by running `npm run check:env`; resolve all reported mismatches.
4. Start the development server with `npm run dev` (Turbopack enabled). The app runs at `http://localhost:3000` by default.
5. When adding new dependencies, prefer `npm install` (package-lock is committed).
6. npm 12 applies the `allowScripts` entries in `package.json`. The entries explicitly deny previously blocked dependency hooks. The app uses the installed platform packages and still runs its `patch-package` postinstall.

## Environment Variables

- `env.manifest.ts` is the canonical manifest that describes every variable, its scopes (dev/build/runtime/public), and whether it is a secret. Update this file whenever environment requirements change.
- Sync `.env.local`, deployment manifests (e.g., `cloudbuild.yaml`), and Docker build args with the manifest. Use `npm run check:env` after every change to confirm parity.
- `NEXT_PUBLIC_SUPPORTED_LOCALES` controls the locales exposed by the router. Defaults come from `src/config/locales.ts` but should remain consistent across runtime and build environments.
- Keep secrets out of the repository. Non-public values belong in Secret Manager or your local `.env.local` only.

## Database Workflow (Drizzle ORM)

- Schema definitions live in `src/db/schema`. Update `schema/index.ts` to re-export new tables/enums so Drizzle migrations and services can import them.
- Generate SQL migrations with `npm run db:generate` and commit the resulting files under `drizzle/`.
- Apply migrations locally with `npm run db:migrate` (uses `.env.local` credentials) or `npm run db:push` for schema synchronization.
- Keep the esbuild overrides scoped to `drizzle-kit` and `tsx`. Drizzle Kit uses the 0.25 release line, including its legacy loader, and tsx uses the 0.28 line. `drizzle-kit export --sql` checks schema loading without connecting to the database.
- `npm run db:reset` drops application tables and enums; `npm run db:setup` performs a reset followed by a push. Use cautiously.
- `npm run db:studio` launches the Drizzle Studio inspector. `npm run db:seed` is currently a no-op placeholder; keep it updated if a real seed workflow is introduced.
- Services under `src/db/services` should be covered by Jest tests co-located in the same directory.
- Paid audiobook and self-print starts must go through `src/lib/product-generation.ts`; it owns the durable request, direct order binding, reward entitlements, queue-confirmed requested event, and compensation contract.

IMPORTANT: We currently only have ONE database instance, used on both development and production. Any changes to the development also affects productions. Alert user if any migration can delete or drop any data or make the production environment with errors.

## Development & Quality Checklist

Run these commands after making code changes and before committing or opening a PR:

- `npm run lint` – ESLint (flat config via `eslint.config.mjs`)
- `npm run typecheck` – TypeScript 7 `tsc --noEmit` through the `typescript-native` npm alias. Next.js builds and Jest still use TypeScript 6 through the `typescript` package.
- `npm run test` – Jest unit tests (includes React Testing Library and server-side utilities)
- `npm run format` – Prettier validation (run this after every code change; use `npm run format:fix` if issues pop up)
- `npm run i18n:parity` – Ensures locale bundles remain aligned with `en-US`
- `npm run i18n:keys` – Regenerates `src/types/translation-keys.d.ts` after modifying source translations
- `npm run test:e2e` – Playwright tests (requires `npm run dev` running separately; auth state auto-refreshes unless `SKIP_AUTH_SETUP=1`)
- `npm run test:e2e:anon` – Anonymous Playwright smoke suite for missing translation detection (sets `SKIP_AUTH_SETUP=1` automatically)
- `npm run check:env` – Validate environment parity when env-related files change

Only run the localization, env, or database commands when you touch the corresponding areas, but ensure CI-critical checks (`lint`, `typecheck`, `test`) are green for every change set.

To include FAQ service integration tests in Jest, create an empty `mythoria_faq_test` database on a disposable PostgreSQL cluster bound to `127.0.0.1`. Set `FAQ_TEST_DATABASE_URL` to its PostgreSQL URL with an explicit port before running `npm test -- --runInBand`. The suite applies the FAQ table DDL and inserts its own fixture data.

## Localization Workflow

- `src/messages/en-US` is the source-of-truth locale. Mirror file names across every locale directory. HTML fragments (e.g., legal pages) also require parity.
- Use `useTranslations`/`getTranslations` from `next-intl` with typed keys from `TranslationKey` to avoid runtime typos.
- After editing translations:
  - Run `npm run i18n:keys` to refresh the generated union type.
  - Run `npm run i18n:parity` to detect missing or extra keys across locales.
  - Optionally prune unused keys with `npm run i18n:prune:pt-PT:common` (or adjust the locale/namespace parameters as needed).
- Keep the allowlist in `src/messages/i18n-keep.json` updated if certain keys must never be pruned.

## Playwright & PWA Notes

- Run the complete disposable Postgres and Chromium fixture with `npm run test:e2e:isolated`. See [Playwright testing](docs/playwright.md) for prerequisites, project boundaries and real Clerk testing.

- Playwright stores auth state in `tests/playwright/.auth/user.json`. Force regeneration with `REFRESH_AUTH=1` if credentials expire. Anonymous suites bypass auth state by setting `SKIP_AUTH_SETUP=1`.
- The application ships with a PWA offline fallback located at `/offline`. Middleware bypasses locale redirects for that route—preserve this behavior when adding new middleware logic.

## Deployment

- Production builds use `npm run build` (standalone output) followed by `npm run start` for local verification.
- Google Cloud Run deployment is handled via `npm run deploy:production` (Cloud Build). Update Docker build args and environment substitutions alongside manifest changes.
- During dependency or Next.js version upgrades, verify server-only packages that use gRPC (for example `@google-cloud/pubsub`, `google-gax`, `@grpc/grpc-js`) stay externalized via `serverExternalPackages` in `next.config.ts`. If not, workflow-triggering Pub/Sub publishes can fail at runtime with 500 errors such as `Failed to start ... workflow`.

## PR & Commit Guidelines

- Follow Conventional Commit messages (e.g., `feat: add X`, `fix: handle Y`).
- Include updated tests and documentation for any user-facing or behavioral change.
- Keep the working tree clean: run the commands above, stage intentional changes only, and ensure `git status` is clean before finishing.

## Referral platform v1 (2026-09-09)

See the [referral implementation and operations guide](docs/referrals.md) for this service's responsibilities, updated contracts, configuration, schema ownership and validation. The feature is implemented locally; production migration, deployment and pilot activation require their separate rollout checkpoints.

## Referral welcome email (2026-09-13)

The expanded owner welcome is implemented in `src/lib/referrals/invitation.ts` and the existing outbox drain. Keep initial invitation enqueue transactional and preserve recipient/delivery identity. Do not gate sending on live commission flags or first sign-in. See `docs/referrals.md` for retry/cancellation and isolated welcome integration test requirements.

## Story templates and optional guidance

See [the local contract](docs/story-templates.md) and [cross-service runbook](../docs/STORY_TEMPLATES.md). Story templates are available to all users. Keep draft and structure retries idempotent, private job polling owner-scoped, and accepted jobs recoverable during rollback. Never run integration fixtures against the production-shared development database.

## Premium children’s books

See [the WebApp contract](docs/premium-children-books.md) for premium selection, queue acceptance, private reading, rollback and validation. Keep each book revision pinned to its generation and hash. Never serve premium canonical page text or artwork through the conventional chapter or cached navigation paths.

Read `editionLayout` from the verified manifest. Embedded-lettering editions carry a separate accessible transcript and frozen publication details. Missing layout identifies the historical overlay renderer.

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

## Customer research surveys (2026-10-28)

See the [cross-service contract](../docs/SURVEYS.md). Survey definitions are code (`src/surveys/definitions`, contract `src/lib/surveys/definition-schema.ts`) published immutably with `npm run surveys:validate` / `npm run surveys:publish` (dry run; `-- --apply` writes). Changing wording, options or branching of a published version requires a new version file. Respondents answer via opaque HMAC links (`src/lib/surveys/tokens.ts`, `SURVEY_LINK_SECRET`) without login; reward redemption requires the invited author's Clerk session and goes through `startProductGeneration` with `funding: { type: 'survey_reward' }` (no credit debit, `funding_source = 'survey_reward'` — never count as paid). Migration `0045_survey_foundation` needs explicit authorization before it is applied.

## OpenAI ChatGPT Ads tracking (2026-11-16)

See [docs/openai-ads.md](docs/openai-ads.md) for the approved event map, original consent evidence and release controls. Use the shared `conversions.*` constructors and `enqueueAdConversion` inside the server business transaction. Advertising delivery requires both grants and the matching original receipt. Keep browser collection and vendor delivery separate. Preserve the existing `OPENAI_ADS_CAPI_KEY` Secret Manager binding and delivery cutoff during release.

## Biographer migration recovery (2026-11-17)

See [the recovery runbook](docs/biographer-database-rollout.md). Master migration `0049_openai_ads_conversions` is deployed; the original feature branch's colliding, unapplied `0049–0056` artifacts are superseded on the recovery branch by generated `0050_biographer_complete`. Do not edit production ledger history or migrate from the superseded branches. `npm run db:biographer` is read-only by default; its separately authorized apply path pins the reviewed SQL, uses a bounded transaction and checks the result. Freeze all other deploys/migrators during application: the tool's locks do not exclude non-cooperating runners. Use free local PostgreSQL/embedded rehearsal for fixtures, never the shared production database. A dedicated manual shared-database smoke test requires the runbook's precautions. This preparation does not authorize a production migration.

Execution update: the user subsequently authorized migration. `0050_biographer_complete` is applied (ledger ID 129), with successful fresh backup and independent postflight; see [execution record](docs/biographer-migration-applied-2026-11-17.md). Do not apply it again. `npm run biographer:local -- start|status|stop` manages WebApp plus SGW API/live processes in the sibling feature checkout using their npm development scripts; no Admin/Notification Engine is started. See [local testing](docs/biographer-local-testing.md). Proposals require no external search provider; new source-evidence arrays are empty and previously approved snapshots are preserved. Complete local book orchestration remains unconfigured; never assume localhost generation bypasses production Cloud Workflows/credits.

Story Whisperer is the single-author Step 2 interview. See [its storage and service contracts](docs/biographer.md) and the [local test guide](docs/biographer-local-testing.md). Use the regular structure job and wizard pricing for its handoff. Keep the internal usage relay schema aligned with SGW live-usage.ts. See the usage section in docs/biographer.md.

Voice startup uses the authenticated `POST /api/biographer/voice-startup` audit described in [Biographer](docs/biographer.md). Keep reports free of interview content, credentials and personal identifiers.

## Paid print proofs

Migration 0063 adds proof-bound layout reviews, frozen-source correction references and local printer assignments. Keep raw QA findings intact. Admin may accept recognized editorial warnings. A documented force acceptance is limited to `chapter_content_missing` on the current unsent standard proof after visual review and both PDF integrity checks. Require the exact proof identity, explicit attestation and private justification. Other critical or unrecognized findings remain blocking. Acceptance never supplies purchaser consent. Use the same WebApp reservation and evidence checks for manual and scheduled printer emails. Partner automation defaults off and covers the eligible assigned backlog when enabled. A delivery in progress cannot be retried. Reconcile or retire the exact Notification Engine reservation before any verified manual replacement.

WebApp owns paid print intents, generation-pinned proof manifests, versioned review and supplier reconciliation. An authenticated Admin ticket may release a staff-reviewed order. The authenticated print worker may release an eligible customer-paid Lulu order after signed-in approval or expiry of the current proof review. Selecting Lulu defaults new paid purchases to automatic release and supports an explicit global pause. Both paths use the same release reservation. See [the paid print operations guide](docs/PRINT_FULFILLMENT.md).

Purchaser print pages use authenticated, uncached endpoints under `/api/print-orders`. Verify the original purchase before serving the frozen delivery snapshot, issuing a new link to the current proof, or accepting approval or a problem report. Localized proof emails link back to the same signed-in order page. Start the UTC review window from Notification Engine's durable confirmation of the current version. Preserve disputed proof evidence across revisions and reconcile uncertain Lulu creates without resubmitting them.

Premium books publish as online editions. The owner reader and My Stories use the premium manifest for image edits, copies, and on-demand product actions. Keep credit and edition updates atomic. Use the print checkout metadata endpoint for public buyers, and enforce owner-only access on editing routes.

## Product experiments

The reviewed rollout windows, first-party assignment contract, and D7/D30 readout are documented in [product experiments](docs/analytics/product-experiments.md). Keep new enrollment disabled until v2 measurement reconciles.

## Print order recovery

WebApp owns physical order intents, immutable shipping snapshots and direct order consumption. Customer checkout can resume a reserved order after a lost response. Keep proof preparation and supplier release separate. Coordinate changes to Admin create/recover commands and held-address corrections with the [print runbook](docs/PRINT_FULFILLMENT.md#order-recovery-and-address-preflight).

## Direct payments

Stripe-funded orders require an explicit product tax code before reservation. Direct invoices require Stripe VAT evidence. Never apply the historical credit fallback to these orders. See the [release checklist](docs/direct-payments-release.md) for manual refund review and scheduler activation.

WebApp owns euro orders, balances, entitlements, checkout, refunds and reconciliation. Pausing checkout preserves existing payment callbacks, paid work, refunds and reconciliation. Legacy balance writes remain retired. Coordinate cutover and recovery across services using the [shared direct-payments guide](../docs/DIRECT_PAYMENTS.md). Migration `0066_euro_final_adjustments` adds payment reviews, independent print switches and cent-denominated promotions. Follow the [editorial release guide](docs/euro-editorial-release.md) for guarded FAQ and blog publication. The implementation and this documentation do not authorize a production migration, deployment or activation.

<!-- BEGIN:nextjs-agent-upgrade -->

## Next.js upgrade reminders

Upgrade reminders emitted by this project's installed Next.js CLI during `next dev` or `next build` are part of the `experimental.agentUpgrade` workflow. Follow these reminders' instructions while respecting user instructions declining upgrades.

<!-- END:nextjs-agent-upgrade -->

## Marketing analytics (December 2026)

Follow [marketing measurement](docs/analytics/marketing.md) and [campaign URLs](docs/analytics/campaign-landing-templates.md). These supersede older browser conversion instructions. Never attach a later account receipt to an earlier event. Use the dedicated disposable marketing_test database for the commerce drain integration test. The [authentication and sharing endpoints](docs/analytics/marketing.md#authentication-and-shared-reading) reuse the original receipt. Credit GA4 allocations depend on issued KeyInvoice totals. Review migration `0064_story_ads_evidence` before release and use a separate empty loopback `mythoria_story_ads_test` database for the [mocked generation conversion suite](docs/openai-ads.md#verification).

## Local printer emails

South Spirit defaults to pickup. Other local printers default to shipping. Pickup drafts omit the customer’s address, phone, email and tax details. Changing the delivery method or message requires a fresh preview. The Gmail adapter adds the configured sender’s signature at send time.

Only an authenticated Admin can request urgent local dispatch during an active purchaser review. Require the current delivered proof, an inbox check, a fresh preview and a private reason of 10–500 characters. This exception bypasses only the wait for approval or expiry. Keep objections, delivery failures, payment, holds, cancellation, QA and supplier locks enforced. Never record purchaser consent or apply this exception to automatic dispatch or Lulu.

Stripe-backed print checkout requires migration 0068. Keep the private delivery snapshot out of payment metadata and logs. Preserve both the verified webhook and the direct payment reconciliation path in the [print guide](docs/PRINT_FULFILLMENT.md#stripe-print-fulfillment).
