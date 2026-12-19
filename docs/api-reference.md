# Mythoria Web App - API Reference

## Overview

The Mythoria Web App provides a comprehensive REST API for story management, user operations, and AI-powered content generation. All API endpoints follow RESTful conventions and return JSON responses.

## Authentication

### Authentication Methods

- **User Authentication**: JWT tokens via Clerk authentication
- **API Keys**: Service-to-service authentication for internal services
- **Session Cookies**: Browser-based authentication for web interface

### Headers

```http
Authorization: Bearer <jwt_token>
Content-Type: application/json
X-API-Version: v1
```

## Base URL

```
Production: https://app.mythoria.com/api
Staging: https://staging.mythoria.com/api
Development: http://localhost:3000/api
```

## API Endpoints

### User Management

#### Get User Profile

```http
GET /api/user/profile
```

**Response:**

```json
{
  "id": "user_123",
  "email": "user@example.com",
  "name": "John Doe",
  "avatar": "https://example.com/avatar.jpg",
  "plan": "premium",
  "preferences": {
    "language": "en",
    "theme": "light",
    "notifications": true
  },
  "created_at": "2025-01-01T00:00:00Z",
  "updated_at": "2025-06-27T00:00:00Z"
}
```

#### Update User Profile

```http
PUT /api/user/profile
```

**Request Body:**

```json
{
  "name": "John Doe",
  "preferences": {
    "language": "en",
    "theme": "dark",
    "notifications": false
  }
}
```

#### Get User Preferences

```http
GET /api/user/preferences
```

#### Update User Preferences

```http
PUT /api/user/preferences
```

### Story Management

#### List Stories

```http
GET /api/stories?page=1&limit=10&status=all&sort=created_at
```

**Query Parameters:**

- `page` (optional): Page number (default: 1)
- `limit` (optional): Items per page (default: 10, max: 100)
- `status` (optional): Filter by status (all, draft, published, archived)
- `sort` (optional): Sort field (created_at, updated_at, title)
- `order` (optional): Sort order (asc, desc)

**Response:**

```json
{
  "stories": [
    {
      "id": "story_123",
      "title": "The Magic Adventure",
      "status": "draft",
      "outline": "A young hero discovers magical powers...",
      "characters": ["hero", "mentor", "villain"],
      "setting": "fantasy_castle",
      "word_count": 2500,
      "created_at": "2025-06-01T00:00:00Z",
      "updated_at": "2025-06-27T00:00:00Z"
    }
  ],
  "pagination": {
    "page": 1,
    "limit": 10,
    "total": 25,
    "pages": 3
  }
}
```

#### Count Stories Across Mythoria

```http
GET /api/stories?action=count
```

This public endpoint returns `{ "count": 37 }` when `stories` contains 37 rows. Every row contributes once, including private stories, drafts, copies, and fixtures. Successful results are shared in process for 60 seconds. Responses send `Cache-Control: no-store`. The homepage counter displays 1.5× this value, rounded to the nearest whole number. The endpoint itself stays the exact row count.

#### Create Story

```http
POST /api/stories
```

**Request Body:**

```json
{
  "title": "My New Story",
  "outline": "A brief description of the story",
  "characters": ["protagonist", "sidekick"],
  "setting": "modern_city",
  "genre": "adventure",
  "target_audience": "children"
}
```

#### Get Story Details

```http
GET /api/stories/{story_id}
```

**Response:**

```json
{
  "id": "story_123",
  "title": "The Magic Adventure",
  "status": "draft",
  "outline": "A young hero discovers magical powers...",
  "characters": [
    {
      "name": "Alex",
      "role": "protagonist",
      "description": "A brave young person with hidden powers"
    }
  ],
  "chapters": [
    {
      "id": "chapter_1",
      "title": "The Beginning",
      "content": "Once upon a time...",
      "word_count": 500,
      "order": 1
    }
  ],
  "setting": "fantasy_castle",
  "genre": "adventure",
  "word_count": 2500,
  "created_at": "2025-06-01T00:00:00Z",
  "updated_at": "2025-06-27T00:00:00Z"
}
```

#### Update Story

```http
PUT /api/stories/{story_id}
```

The standard story editor uses `PATCH /api/stories/{storyId}/edit` for metadata updates. Omit `targetAudience` to preserve the saved value. Send a supported audience enum value to set it or `null` to clear it. An empty string from older editors also clears it. Invalid metadata returns HTTP 400.

#### Delete Story

```http
DELETE /api/stories/{story_id}
```

### Story Elements Management

#### Get Story Elements

```http
GET /api/stories/{story_id}/elements
```

#### Create Story Element

```http
POST /api/stories/{story_id}/elements
```

**Request Body:**

```json
{
  "type": "chapter",
  "title": "Chapter 1: The Beginning",
  "content": "Once upon a time in a magical land...",
  "order": 1,
  "metadata": {
    "word_count": 500,
    "reading_time": "2 minutes"
  }
}
```

#### Update Story Element

```http
PUT /api/stories/{story_id}/elements/{element_id}
```

#### Delete Story Element

```http
DELETE /api/stories/{story_id}/elements/{element_id}
```

### AI Generation

#### Generate Story Outline

```http
POST /api/ai/generate-outline
```

**Request Body:**

```json
{
  "prompt": "A story about a young wizard learning magic",
  "genre": "fantasy",
  "target_audience": "children",
  "length": "short",
  "characters": ["young wizard", "wise mentor"],
  "setting": "magic school"
}
```

**Response:**

```json
{
  "outline": {
    "title": "The Young Wizard's Journey",
    "summary": "A coming-of-age story about magical discovery",
    "chapters": [
      {
        "title": "Arrival at Magic School",
        "summary": "The protagonist discovers their magical abilities"
      }
    ],
    "characters": [
      {
        "name": "Luna",
        "role": "protagonist",
        "description": "A curious young person with untapped magical potential"
      }
    ],
    "themes": ["friendship", "courage", "self-discovery"]
  },
  "generation_id": "gen_123"
}
```

#### Generate Chapter

```http
POST /api/ai/generate-chapter
```

**Request Body:**

```json
{
  "story_id": "story_123",
  "chapter_outline": "The protagonist meets their mentor",
  "previous_chapters": ["chapter_1_content"],
  "character_descriptions": {},
  "tone": "adventurous",
  "length": "medium"
}
```

#### Enhance Text

```http
POST /api/ai/enhance-text
```

**Request Body:**

```json
{
  "text": "The wizard walked into the room.",
  "enhancement_type": "descriptive",
  "tone": "mysterious",
  "target_audience": "children"
}
```

#### Generate Image

```http
POST /api/ai/generate-image
```

**Request Body:**

```json
{
  "prompt": "A young wizard casting their first spell",
  "style": "fantasy_illustration",
  "aspect_ratio": "16:9",
  "quality": "high"
}
```

### Export Operations

#### Generate PDF Export

```http
POST /api/export/pdf
```

**Request Body:**

```json
{
  "story_id": "story_123",
  "format": "book",
  "include_images": true,
  "font_size": "medium",
  "page_size": "A4"
}
```

**Response:**

```json
{
  "export_id": "export_123",
  "status": "processing",
  "estimated_completion": "2025-06-27T10:00:00Z"
}
```

#### Check Export Status

```http
GET /api/export/{export_id}/status
```

**Response:**

```json
{
  "export_id": "export_123",
  "status": "completed",
  "download_url": "https://example.com/download/story.pdf",
  "expires_at": "2025-06-28T00:00:00Z"
}
```

#### Generate Audiobook

```http
POST /api/stories/{storyId}/generate-audiobook
```

Requires an authenticated author who owns a published story. Optional `Idempotency-Key` header.

**Request Body:**

```json
{
  "voice": "Sulafat",
  "includeBackgroundMusic": true,
  "analyticsContext": {}
}
```

- `voice` (optional): a voice valid for the configured TTS provider (`NEXT_PUBLIC_TTS_PROVIDER`, default `google-genai`: Charon, Aoede, Puck, Kore, Fenrir, Orus, Zephyr, Sulafat; OpenAI: alloy, ash, ballad, coral, echo, fable, nova, onyx, sage, shimmer, verse). When missing or empty, the recommended voice for the story's target audience is used. An invalid voice returns `400`.
- `includeBackgroundMusic` (optional, default `true`).
- `analyticsContext` (optional): browser analytics context.

Include the confirmed `directOrderId` for a paid request and reuse it on retry. A newly queued run returns HTTP 202 with `success`, `message`, `storyId`, `runId`, `voice`, `status` and `adEventId`. HTTP 402 indicates that payment is required.

### Analytics

#### Get Story Analytics

```http
GET /api/stories/{story_id}/analytics
```

#### Get User Analytics

```http
GET /api/user/analytics?period=30d
```

## Error Handling

### Standard Error Response

```json
{
  "error": {
    "code": "VALIDATION_ERROR",
    "message": "The request data is invalid",
    "details": {
      "field": "title",
      "message": "Title is required"
    }
  },
  "request_id": "req_123"
}
```

### HTTP Status Codes

- `200` - Success
- `201` - Created
- `400` - Bad Request
- `401` - Unauthorized
- `403` - Forbidden
- `404` - Not Found
- `422` - Unprocessable Entity
- `429` - Too Many Requests
- `500` - Internal Server Error

### Error Codes

- `VALIDATION_ERROR` - Request validation failed
- `AUTHENTICATION_ERROR` - Authentication required or failed
- `AUTHORIZATION_ERROR` - Insufficient permissions
- `NOT_FOUND` - Resource not found
- `RATE_LIMIT_EXCEEDED` - Too many requests
- `payment_required` - Review and confirm the direct order before starting the paid action
- `GENERATION_ERROR` - AI generation failed
- `EXPORT_ERROR` - Export processing failed

## Rate Limiting

### Limits by Plan

- **Free Plan**: 100 requests per hour
- **Premium Plan**: 1000 requests per hour
- **Enterprise Plan**: 5000 requests per hour

### Rate Limit Headers

```http
X-RateLimit-Limit: 1000
X-RateLimit-Remaining: 999
X-RateLimit-Reset: 1640995200
```

## Webhooks

### Webhook Events

- `story.created` - New story created
- `story.updated` - Story updated
- `story.completed` - Story marked as completed
- `export.completed` - Export processing completed
- `user.upgraded` - User plan upgraded

### Webhook Payload Example

```json
{
  "event": "story.completed",
  "data": {
    "story_id": "story_123",
    "user_id": "user_456",
    "title": "The Magic Adventure",
    "completed_at": "2025-06-27T10:00:00Z"
  },
  "timestamp": "2025-06-27T10:00:00Z"
}
```

## SDK Libraries

### JavaScript/TypeScript

```bash
npm install @mythoria/api-client
```

```javascript
import { MythoriaClient } from '@mythoria/api-client';

const client = new MythoriaClient({
  apiKey: 'your-api-key',
  baseUrl: 'https://app.mythoria.com/api',
});

const stories = await client.stories.list();
```

### Python

```bash
pip install mythoria-python
```

```python
from mythoria import MythoriaClient

client = MythoriaClient(api_key='your-api-key')
stories = client.stories.list()
```

---

**Last Updated**: June 27, 2025  
**API Version**: v1  
**Component Version**: 0.1.1

## Referral platform v1 (2026-09-09)

See the [referral implementation and operations guide](referrals.md) for this service's responsibilities, updated contracts, configuration, schema ownership and validation. The feature is implemented locally; production migration, deployment and pilot activation require their separate rollout checkpoints.

## Direct payments

The same-origin `DELETE /api/user/delete-account` requires `expectedUserId` (the signed-in Clerk ID), `expectedBalanceCents` and `confirmForfeit` set to true. A changed identity, changed balance or unresolved activity returns HTTP 409. This includes open purchases by other customers of the author's public books. An external identity deletion holds the account for review without forfeiture.

Direct-payment quote, balance, checkout and order endpoints are under `/api/direct-payments`; the WebApp owns the ledger and internal command and reconciliation routes. When checkout is paused, retain history, signed callbacks, refunds and recovery. No setting restores the former cart. See the [cross-service contract and rollout guide](../../docs/DIRECT_PAYMENTS.md) before changing contracts or activation.

Stripe collects the billing address for externally funded orders. For printed books, checkout also records the validated delivery country and fulfillment provider mode with the payment. These details support fiscal review when invoice issuance cannot be automated.

Admin uses the OIDC-protected `POST /api/internal/direct-payments/command`. A `grant` takes the author UUID, a stable request UUID (`requestKey`), a private reason and integer `amountCents` from 1 through 100000. Use `grantStatus` with the original `authorId` and `requestKey` to reconcile an uncertain result. Verify the journal receipt before notifying the customer.

The Admin overview from `POST /api/internal/direct-payments/command` includes each order's `refundedCents`, `pendingRefundCents` and `refundableCents`. Refunds in `pending` or `requires_action` reserve part of the captured amount. Available cents exclude completed refunds and these reservations. The refund command rechecks availability and supplier eligibility before reserving another refund.

`walletReturnedCents` is the total posted to the purchaser's wallet for that order. It includes a matching release of the original wallet contribution and any external funds the purchaser chose to convert to wallet balance. `convertedCents` continues to report just the external funds converted. Stripe refunds remain in `refundedCents`.

`GET /api/direct-payments/orders/{id}` verifies the signed-in purchaser and returns the current order status, fulfilment action ID when available, and any open Stripe checkout URL. The `dispatchPending` flag identifies an audiobook or PDF run reserved against the purchase that still needs dispatch confirmation. Resubmit the original inputs to its product endpoint using the same `directOrderId` to retry the existing run. Send a same-origin `POST` to the order endpoint to resume a reserved order whose Stripe session was never opened. This uses the existing reservation and Stripe idempotency key.

For a paid print, `printTicketPending` indicates that Admin has yet to confirm a ticket. Show the paid state and offer a retry. Send a same-origin `POST /api/print-requests/checkout` with `{"recover":{"directOrderId":"<order UUID>"}}`. The server matches the purchaser, book and original print request and reuses the saved fulfilment. Never start another purchase to recover a ticket. Offer the order link when `printOrderAvailable` is true.

The supported locale in the checkout return path takes precedence over the stored profile language for Stripe Checkout. A missing or unsupported locale falls back to the profile preference.

## Self-print PDF recovery

`GET /api/stories/{storyId}/self-print` returns the latest authorized self-print request's `runId` and `status` as `purchase`, or `null`. Use `?run={runId}&part=cover` or `part=interior` for an owner-checked redirect to a short-lived URL for that exact file. The same account must hold the unrefunded request and still have access to the published story. Responses bypass shared caching.

The localized customer URL is `/{locale}/self-print/{storyId}?run={runId}`. For an already paid, unfulfilled order use `?recoverOrder={orderId}`. Recovery of a completed order is read-only. Historical standard PDFs held at mutable story-level paths cannot be verified against a purchased run, so the page points customers to the original email and support. Premium recovery uses the paid run's frozen revision.

## Mobile library and profile · 14 December 2026

- `GET /api/stories/count` remains scoped to the current author. The total `count` is retained. The profile uses `completed` for published stories and `drafts` for drafts. Writing and temporary records do not inflate either figure.
- `GET /api/my-stories` exposes `isCopy: true` on new copies marked by the standard or premium copy service. This badge is distinct from readiness and public sharing. The original book title remains unchanged. Older copies without the marker cannot be identified reliably from a title match.
- `GET /api/faq` renders stored escaped paragraph breaks as paragraphs. The old Portuguese welcome-email notice has a scoped display correction while its outdated text is present. Replace it in the editorial source when convenient.
- For the mobile checks, see the [Phase 3 report](../../docs/audits/2026-12-14T15-02-36.949Z-mythoria-fd320d/auditoria.html).

## Drafts, profile saves and editing · 14 December 2026

- `GET /api/profile` returns the signed-in author's profile with private, no-store caching. The profile page sends one changed field per `PATCH /api/profile` with an optional `expectedAuthorId`. A mismatch returns 409. An explicit PT prefix accepts nine digits after whitespace removal. Other countries retain their formats. Clearing the number stores null. This checks format only. A 400 with `invalid_pt_fiscal_number` prompts correction.
- Text changes wait 700 ms and flush on blur, page hide or unmount. Saves for a field run in order. Only an HTTP success with `success: true` displays saved. Failed requests can be retried on the page. A hard browser shutdown or a loss of connectivity can still interrupt pending work.
- Step 1 saves the displayed author and dedication in browser storage, tied to the signed-in account. The active tab takes precedence. Unattributed older entries stay in storage and are ignored. Review uses the book's server details for recovery, retries and unrelated drafts. A fresh template story clears the previous session. Step 2's fresh start resets the story ID in both storage areas while retaining the details just entered.
- `POST /api/stories/{storyId}/chapters/{chapterNumber}/edit` saves a new standard chapter version. The server normalizes `htmlContent` before saving, preserving paragraphs, line breaks and supported text formatting while removing pasted alignment and layout overrides. AI text edits use the same normalization when saving a chapter version.
- `PUT /api/stories/{storyId}/chapters/{chapterNumber}/edit` reads a snapshot. Send `version` alone for an exact match or include `direction` (`previous` or `next`) to find the nearest saved version across gaps. The returned chapter includes `hasPreviousVersion` and `hasNextVersion`. The owner or an editor can preview history read-only. Returning to the current editor preserves unsaved text and title. No historical snapshot is saved by previewing it.
- See [private link management](features/story-sharing.md) for owner permissions and [the payment runbook](../../docs/DIRECT_PAYMENTS.md) for translation retries.
- See the [Phase 2 mobile report](../../docs/audits/2026-12-14T15-24-38.144Z-mythoria-9dbd4f/auditoria.html) for the local validation scope.

## Email campaign attribution recovery

Authenticated POST `/api/email-campaign-attribution/link` skips database work without a valid receipt. It retries the scoped read or first-link-only update once on connection failures. The browser retries transient failures after one and five seconds while the author stays signed in. Database warnings include elapsed time and pool counts without SQL or parameters.

### Fiscal review and analytics availability

Country codes on final-consumer documents are checked against KeyInvoice before recording a submission. The payment fiscal outbox parks known country and tax holds in `review`. Inspect the fiscal event trail and provider series before manual recovery. A prior submission without a document number still requires reconciliation. Never clear the submission event to force a retry. The outbox review row does not block the protected fiscal recovery process.

The attribution endpoint retries only fast transient receipt reads once. On continued transient unavailability it returns HTTP 202 with `captured: false` without attempting a write.
