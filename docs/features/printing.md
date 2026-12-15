# Printing & Self-Print Workflow

For current physical orders and PDF packages use the [direct-payment runbook](../../../docs/DIRECT_PAYMENTS.md). The old credit examples below describe the earlier checkout. Revalidate fulfillment eligibility independently from price, show the full euro quote, and confirm any print cancellation before charging or refunding.

## Purpose

Mythoria offers two printing-related paths:

1. **Print & ship (keepsake order)** – Order a physical book that Mythoria prints and ships to a saved address.
2. **Self-print (PDF download)** – Generate print-ready PDFs that are emailed to you so you can print locally.

Both current flows require a verified euro order or applicable gift and a **published** story, and are available from the story experience and library UI.

## End-user experience

### Print & ship (keepsake order)

**Entry point**

- Open a published story and choose the print action. This navigates to `/stories/print/[storyId]` in the current locale.
- If you are signed out, you are asked to sign in or create an account first.

**Step 1 — Story preview**

- You see the story synopsis and front cover (if available).
- Continue to shipping details.

**Step 2 — Shipping address**

- Choose a delivery address from your saved addresses or create one inline.
- The newest address is auto-selected. You can edit or delete existing addresses.

**Step 3 — Original print options and credit pricing (historical)**

- Print pricing data loads from the active pricing services list.
- The default option is **Printed Soft Cover** (softcover paperback).
- You can adjust the number of copies (1–10). Costs update in real time.
- Total credits are calculated as:
  - **Base price**: printed softcover price (includes first 4 chapters).
  - **Extra chapters**: `(chapterCount - 4) × extraChapterCost × numberOfCopies`.
  - **Extra copies**: `(numberOfCopies - 1) × extraBookCopy`.
  - **Shipping cost**: flat shipping service credit value.
- If your credits are insufficient, a warning appears with a link to buy more credits.

**Order confirmation and print proofs**

Checkout shows payment confirmation and a link back to My Stories. Once the order-specific files pass QA, the purchaser receives the existing confirmation email with the exact interior and cover PDFs. Oversized files use private download links. Customers can reply with their order reference if the pagination or cover needs correction.

As of 2026-11-25 the production provider is **None (manual fulfillment)**. Eligible premium illustrated children's editions offer the square hardcover with manual printer dispatch. The active square rate is 22 credits for the first copy, 18 for each additional copy and 5 per order for shipping. The chapter surcharge applies only to the standard format. A5 hardcover requires a configured Lulu product, Lulu as the default and an active hardcover price.

Staff check the reply inbox and release the reviewed proof from its linked ticket. Preparing and emailing proofs are independent of supplier release. The Lulu adapter supports supplier-specific proof preparation and release once configured for an approved environment.

See the [paid print operations runbook](../PRINT_FULFILLMENT.md) for provider settings, secure file storage, scheduler setup, supplier payment, and recovery. See [sandbox verification](../lulu-sandbox.md) for a synthetic supplier smoke test.

### Self-print (PDF download)

**Entry point**

- The **SelfPrintModal** can be opened from multiple story pages (public or private views), including the story library, read view, and listen view.

**Required inputs**

- Your account email is required (the PDFs are always sent there).
- You can add additional CC recipients by entering multiple emails.

**What happens when you submit**

- Credits are checked and then deducted immediately.
- The printable PDFs are generated asynchronously.
- You receive an email with the download links when the files are ready.
- If the workflow fails, credits are refunded automatically.

## Developer implementation

### Front-end routes & components

**Print & ship UI**

- Page: `src/app/[locale]/stories/print/[storyId]/page.tsx`
- Wizard orchestrator: `src/components/print-order/PrintOrderContent.tsx`
- Step components:
  - Story review: `src/components/print-order/steps/StoryStep.tsx`
  - Address selection: `src/components/print-order/steps/AddressStep.tsx`
  - Pricing + credits: `src/components/print-order/steps/PaymentStep.tsx`
- Translations: `PrintOrder` namespace in `src/messages/*/PrintOrder.json`.

**Self-print UI**

- Modal: `src/components/self-print/SelfPrintModal.tsx`
- The modal fetches pricing, credits, and account email before enabling submission.
- Translations: `SelfPrintModal` namespace in `src/messages/*/SelfPrintModal.json`.

### API endpoints

**`POST /api/print-requests`** – Create a print & ship order

1. Validate the published story, purchaser-owned address, supported market, active binding price and server-calculated credits.
2. Stage the checkout intent and create its linked Admin ticket idempotently.
3. Debit credits and accept the order once. The fulfillment row is durable work for the authenticated reconciliation endpoint.
4. Render and QA the exact order-specific files, then deliver the order confirmation. A ticket action is required for supplier release.

**`GET /api/print-requests`** – List print requests

- Optional filters: `storyId`, `status`.

**`GET /api/print-requests/options?storyId={storyId}`** – Check available formats for the signed-in purchaser and story

- Eligible premium editions expose only the square hardcover and return the published revision for checkout. Omitting `storyId` returns the generic A5 options.

**`GET /api/pricing/services`** – Load pricing used in the print order wizard

- Includes `printedSoftCover`, `printedHardCover`, `extraBookCopy`, `extraChapterCost` and `shippingCost` when active.

**`GET /api/pricing/self-print`** – Load pricing for self-print

- Returns the `selfPrinting` credit cost.

**`POST /api/stories/[storyId]/self-print`** – Queue self-print PDFs

1. Authenticates the author and validates the story is published and accessible.
2. Validates recipient emails and ensures an account email exists.
3. Verifies self-print pricing and credit balance.
4. Atomically creates a durable product request and deducts credits with an idempotency key.
5. Calls SGW `/print/self-service` with the stable workflow ID and records `self_print_requested` only after queue success.
6. Compensates once if queueing fails and returns workflow identifiers and updated credit balance on success.

### Physical-order processing

The scheduled WebApp reconciliation endpoint processes paid orders. SGW renders their PDFs under immutable order/run paths in the private proof bucket. Self-print continues to use the separate workflow described below.

### Credit events and pricing seeds

- `selfPrinting` is a dedicated credit event type and pricing seed.
- Local/dev pricing seed: `drizzle/0022_self_print_pricing.sql`.

## Self-print generation pipeline (SGW service)

> The print-generation pipeline runs in the Story Generation Workflow (SGW) service, not inside the web app. The web app only enqueues jobs and reads back URLs.

### Pipeline overview

1. **Print service** (`src/services/print.ts`) renders `interior.pdf` and `cover.pdf` using Puppeteer.
2. **Page processing** (`src/services/pdf-page-processor.ts`) reorders interior pages so chapters start on recto pages and removes blank pages.
3. **CMYK conversion** (`src/services/cmyk-conversion.ts`) converts RGB PDFs to CMYK PDF/X‑1a compliant outputs.
4. **Workflow** (`workflows/print-generation.yaml`) orchestrates generation and returns public URLs.
5. **Storage** (GCS): `{storyId}/print/interior.pdf`, `{storyId}/print/cover.pdf`, `*-cmyk.pdf`, plus HTML debug snapshots.

### Page layout processing (interior)

- Detects full-bleed chapter images using `pdf-parse@2.x` image metadata; no HTML markers required.
- Removes blank pages (including legacy trailing blank page in templates).
- Enforces **recto rule**: chapters must start on odd pages. If the chapter image would land on an odd page, the processor swaps the image and text so the image appears after the text.
- Outputs a page map plus a list of **image page numbers** for CMYK processing.

### CMYK conversion specifics

- Default ICC profile: **CoatedFOGRA39**.
- If ICC profiles are missing or placeholders, Ghostscript falls back to built-in CMYK conversion (workflow continues).
- Errors never block RGB output; the API still returns RGB URLs.

**Ghostscript command (simplified)**

```powershell
gswin64c.exe -dNOPAUSE -dBATCH -dSAFER -dQUIET `
  -sDEVICE=pdfwrite `
  -dCompatibilityLevel=1.4 `
  -sColorConversionStrategy=CMYK `
  -sProcessColorModel=DeviceCMYK `
  -dOverrideICC=true `
  -dRenderIntent=0 `
  -dDeviceGrayToK=true `
  -dPDFX=true `
  -sOutputICCProfile=CoatedFOGRA39.icc `
  -sOutputFile=output-cmyk.pdf `
  metadata.ps input-rgb.pdf
```

### Interior grayscale + color merge

- Two intermediate interiors are produced:
  - **Grayscale/K-only** for text pages.
  - **Full CMYK** for image pages.
- The final interior PDF merges these so **chapter images stay in color** while text pages remain K-only (deep black).
- Covers are always full CMYK.

### Self-print workflow hooks

- `POST /print/self-service` dedupes recipients, auto-adds the author when possible, and starts `print-generation`.
- After upload, `/internal/print/self-service/notify` sends links and logs the execution metadata for observability.
- `RunsService` persists `gcpWorkflowExecution` so notifications can include `metadata.workflowExecutionId`.

### Configuration checklist

| Item           | Notes                                                                                                        |
| -------------- | ------------------------------------------------------------------------------------------------------------ |
| Ghostscript    | Install locally or bundle in Docker; point `GHOSTSCRIPT_BINARY` to `gs` (Linux) or `gswin64c.exe` (Windows). |
| Temp directory | `TEMP_DIR` defaults to system temp; override for writable mounts.                                            |
| ICC profiles   | `npm run setup-icc-profiles` downloads profiles referenced by `src/config/icc-profiles.json`.                |
| Paper config   | `src/config/paper-caliper.json` defines trim, bleed, safe zones, and caliper for spine width.                |
| Pub/Sub        | Print jobs can be triggered from orders via the `mythoria-print-requests` topic.                             |

### Testing & validation (SGW)

| Intent                        | Command                                                                                |
| ----------------------------- | -------------------------------------------------------------------------------------- |
| Verify Ghostscript            | `pwsh -NoProfile -Command "npm run test:ghostscript"`                                  |
| Render sample PDFs & convert  | `pwsh -NoProfile -Command "npm run test:cmyk"`                                         |
| Page layout + image detection | `npm test -- pdf-page-processor`                                                       |
| ICC + Ghostscript health      | `pwsh -NoProfile -Command "npm run cmyk:status"`                                       |
| Exercise API                  | `POST /internal/print/generate` with `generateCMYK: true` while running `npm run dev`. |

### Deployment tips (SGW)

- Allocate **2 vCPU / 2–4 GiB RAM** on Cloud Run.
- Set request timeout ≥900s for large interiors.
- Docker builds install Ghostscript and copy ICC profiles; rerun `npm run setup-icc-profiles` locally before building.

### Troubleshooting (SGW)

| Symptom                              | Likely cause                           | Fix                                                                                       |
| ------------------------------------ | -------------------------------------- | ----------------------------------------------------------------------------------------- |
| `Command failed: gswin64c.exe ...`   | Ghostscript missing or ICC placeholder | Install Ghostscript, update `GHOSTSCRIPT_BINARY`, rerun `npm run setup-icc-profiles`.     |
| `Using built-in CMYK conversion` log | ICC not bundled                        | Ensure Docker build copies `icc-profiles/` and `icc-profiles.json` points to valid files. |
| Temp-file permission errors          | `TEMP_DIR` unwritable                  | Set `TEMP_DIR=/tmp/mythoria-print` and ensure write access.                               |
| Cover alignment issues               | Caliper/trim mismatch                  | Update `paper-caliper.json` and redeploy; confirm bleed = 3mm and safe zone = 10mm.       |

### Output artifacts

Each successful run uploads:

- `interior.pdf` / `cover.pdf` – RGB reference versions for web preview.
- `interior-cmyk.pdf` / `cover-cmyk.pdf` – CMYK PDF/X‑1a print-ready files.
- `interior.html` / `cover.html` – Debug HTML snapshots.

Always review the assets in Cloud Storage after template or caliper updates.

### Public featured-story PDF downloads

When a story is both public and featured in `/get-inspired`, and both `coverPdfUri` and
`interiorPdfUri` are present, anonymous visitors can download the final cover and interior PDFs
from the public story page. The WebApp revalidates those conditions per download request and
streams the selected PDF without exposing the stored URI, requiring an account, or deducting
credits. The Story Generation Workflow already stores the preferred CMYK outputs in these fields
when available; no separate public-print artifact is generated.
