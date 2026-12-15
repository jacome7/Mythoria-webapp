import { accountAvailable } from '@/lib/direct-payments/account';
import { createLogger, format, transports } from 'winston';
import { Webhook } from 'svix';
import { headers } from 'next/headers';
import { WebhookEvent } from '@clerk/nextjs/server';
import { NextResponse } from 'next/server';
import { db } from '@/db';
import { analyticsOutbox, authors } from '@/db/schema';
import { eq, and, isNull, sql } from 'drizzle-orm';
import { detectUserLocaleFromEmail } from '@/utils/locale-utils';
import { authorService } from '@/db/services';
import { clerkCreationTime, canRecoverSignUp, signUpOutboxEntry } from '@/lib/analytics/signup';
import { conversions } from '@/lib/openai-ads/events';
import { enqueueAdConversion } from '@/lib/openai-ads/outbox';

const webhookLogger = createLogger({
  defaultMeta: { service: 'mythoria-webapp', component: 'clerk-webhook' },
  format: format.combine(format.timestamp(), format.json()),
  transports: [new transports.Console()],
});

async function ensureSignUpOutbox(
  clerkUserId: string,
  authorId: string,
  occurredAt: Date | undefined,
  method = 'email',
) {
  if (!canRecoverSignUp(occurredAt)) return;
  await db
    .insert(analyticsOutbox)
    .values({
      ...signUpOutboxEntry(clerkUserId, occurredAt),
      authorId,
      params: { method },
    })
    .onConflictDoUpdate({
      target: analyticsOutbox.dedupeKey,
      setWhere: and(
        isNull(analyticsOutbox.deliveredAt),
        isNull(analyticsOutbox.claimToken),
        isNull(analyticsOutbox.claimedAt),
        eq(analyticsOutbox.occurredAt, occurredAt),
      ),
      set: {
        authorId,
        params: sql`${analyticsOutbox.params} || ${JSON.stringify({ method })}::jsonb`,
      },
    });
  // Idempotent (unique event id): the author-creation transaction usually enqueued it already.
  await enqueueAdConversion(db, {
    conversion: conversions.registrationCompleted(clerkUserId),
    authorId,
    adContext: null,
    occurredAt,
  });
}

export async function POST(req: Request) {
  const headerPayload = await headers();
  const svix_id = headerPayload.get('svix-id');
  const svix_timestamp = headerPayload.get('svix-timestamp');
  const svix_signature = headerPayload.get('svix-signature');

  if (!svix_id || !svix_timestamp || !svix_signature) {
    return new Response('Error occurred -- no svix headers', { status: 400 });
  }

  const payload = await req.text();
  const WEBHOOK_SECRET = process.env.CLERK_WEBHOOK_SECRET;
  if (!WEBHOOK_SECRET) {
    throw new Error('Please add CLERK_WEBHOOK_SECRET from Clerk Dashboard to .env or .env.local');
  }

  const wh = new Webhook(WEBHOOK_SECRET);
  let evt: WebhookEvent;
  try {
    // svix v2: verify() throws on failure and returns nothing, so parse the verified payload.
    wh.verify(payload, {
      'svix-id': svix_id,
      'svix-timestamp': svix_timestamp,
      'svix-signature': svix_signature,
    });
    evt = JSON.parse(payload) as WebhookEvent;
  } catch {
    webhookLogger.warn('verification_failed');
    return new Response('Error occurred', { status: 400 });
  }

  const eventType = evt.type;

  try {
    switch (eventType) {
      case 'user.created':
        await handleUserCreated(evt);
        break;
      case 'user.updated':
        await handleUserUpdated(evt);
        break;
      case 'user.deleted':
        await handleUserDeleted(evt);
        break;
      default:
        break;
    }
    return NextResponse.json({ message: 'Webhook processed successfully' });
  } catch (error) {
    webhookLogger.error('processing_failed', {
      eventType,
      type: error instanceof Error ? error.name : 'unknown',
    });
    return new Response('Error processing webhook', { status: 500 });
  }
}

async function handleUserCreated(evt: WebhookEvent) {
  if (evt.type !== 'user.created') return;

  const {
    id,
    email_addresses,
    external_accounts,
    first_name,
    last_name,
    phone_numbers,
    primary_phone_number_id,
  } = evt.data;
  const occurredAt = clerkCreationTime(evt.data.created_at);
  const signUpMethod = external_accounts?.[0]?.provider?.replace(/^oauth_/, '') || 'email';

  const primaryEmail = email_addresses.find((e) => e.id === evt.data.primary_email_address_id);
  if (!primaryEmail) {
    webhookLogger.warn('missing_primary_email');
    return;
  }

  // Try to get primary phone, or fall back to first phone if primary is not set
  const primaryPhone = primary_phone_number_id
    ? phone_numbers?.find((p) => p.id === primary_phone_number_id)
    : phone_numbers?.[0]; // Fallback to first phone

  const userName = `${first_name || ''} ${last_name || ''}`.trim() || '';
  const userLocale = detectUserLocaleFromEmail(primaryEmail.email_address);

  // Idempotency guard: if author already exists (perhaps created on sign-in) just ensure data is up to date.
  const existing = await db
    .select({ authorId: authors.authorId })
    .from(authors)
    .where(eq(authors.clerkUserId, id))
    .limit(1);
  if (existing.length > 0) {
    const updateData = {
      displayName: userName,
      preferredLocale: userLocale,
      lastLoginAt: new Date(),
      ...(primaryPhone?.phone_number && { mobilePhone: primaryPhone.phone_number }),
    };

    const updated = await db
      .update(authors)
      .set(updateData)
      .where(and(eq(authors.clerkUserId, id), accountAvailable()));
    if (!updated.rowCount) return;

    await ensureSignUpOutbox(id, existing[0].authorId, occurredAt, signUpMethod);
    return;
  }

  try {
    const authorData = {
      clerkUserId: id,
      email: primaryEmail.email_address,
      displayName: userName,
      preferredLocale: userLocale,
      signUpMethod,
      clerkCreatedAt: evt.data.created_at,
      ...(primaryPhone?.phone_number && { mobilePhone: primaryPhone.phone_number }),
    };

    const author = await authorService.createAuthor(authorData);
    await ensureSignUpOutbox(id, author.authorId, occurredAt, signUpMethod);
  } catch (err) {
    // If creation failed due to duplicate email (possible race with other flow), attempt to link clerkUserId to existing email.
    const message = (err as { message?: string }).message || '';
    const isDup =
      message.includes('duplicate key value') && message.includes('authors_email_unique');
    if (isDup) {
      const updateData = {
        clerkUserId: id,
        displayName: userName,
        preferredLocale: userLocale,
        lastLoginAt: new Date(),
        ...(primaryPhone?.phone_number && { mobilePhone: primaryPhone.phone_number }),
      };

      // Resolve the existing account without granting a second welcome gift
      const updated = await authorService.relinkAuthorByEmail(
        primaryEmail.email_address,
        updateData,
      );
      if (updated) {
        await ensureSignUpOutbox(id, updated.authorId, occurredAt, signUpMethod);
      }
      // Profile onboarding handles welcome email delivery.
    } else {
      throw err;
    }
  }
}

async function handleUserUpdated(evt: WebhookEvent) {
  if (evt.type !== 'user.updated') return;

  const { id, email_addresses, first_name, last_name, phone_numbers, primary_phone_number_id } =
    evt.data;

  const primaryEmail = email_addresses.find(
    (email) => email.id === evt.data.primary_email_address_id,
  );

  if (!primaryEmail) {
    webhookLogger.warn('missing_primary_email');
    return;
  }

  // Try to get primary phone, or fall back to first phone if primary is not set
  const primaryPhone = primary_phone_number_id
    ? phone_numbers?.find((p) => p.id === primary_phone_number_id)
    : phone_numbers?.[0]; // Fallback to first phone

  // Respect a user-defined preferred name if present in private metadata (set via profile PATCH)
  // Clerk webhooks include private_metadata and public_metadata in evt.data.
  // We store preferred name at private_metadata.profile.preferredName.
  // If present, we use that instead of rebuilding from first/last names so that
  // profile PATCHes are not immediately reverted by this webhook.
  // If not present, we fall back to "first last" as before.
  // Safely extract preferredName without using 'any'. The Clerk typings do not (yet) expose
  // the nested shape of private_metadata, so we defensively narrow at runtime.
  const extractPreferredName = (e: WebhookEvent): string | undefined => {
    const data: unknown = e.data;
    if (typeof data !== 'object' || data === null) return undefined;
    const privateMetadata = (
      data as { private_metadata?: { profile?: { preferredName?: unknown } } }
    ).private_metadata;
    const candidate = privateMetadata?.profile?.preferredName;
    return typeof candidate === 'string' && candidate.trim() ? candidate.trim() : undefined;
  };

  const preferredName = extractPreferredName(evt);
  const rebuiltName = `${first_name || ''} ${last_name || ''}`.trim() || '';
  const newDisplayName = preferredName ?? rebuiltName;

  // Try updating by clerkUserId first
  const updateData = {
    email: primaryEmail.email_address,
    displayName: newDisplayName,
    lastLoginAt: new Date(),
    ...(primaryPhone?.phone_number && { mobilePhone: primaryPhone.phone_number }),
  };

  const updateResult = await db
    .update(authors)
    .set(updateData)
    .where(and(eq(authors.clerkUserId, id), accountAvailable()));
  // Try to find and update by email instead
  if ((updateResult.rowCount || 0) === 0) {
    const emailUpdateResult = await authorService.relinkAuthorByEmail(primaryEmail.email_address, {
      clerkUserId: id, // Update the clerkUserId
      displayName: newDisplayName,
      lastLoginAt: new Date(),
      ...(primaryPhone?.phone_number && { mobilePhone: primaryPhone.phone_number }),
    });

    if (!emailUpdateResult) webhookLogger.warn('account_update_unavailable');
  }

  // NOTE: Welcome email is intentionally NOT triggered here.
  // The welcome email is sent via the profile PATCH route (/api/profile) when the user
  // updates their displayName during onboarding. That route has proper guards:
  // - Checks welcomeEmailSentAt to prevent duplicates
  // - Updates welcomeEmailSentAt after successful send
  // - Has a 10-minute window check from account creation
  // Triggering here would cause duplicate emails due to race condition with profile PATCH.
}

async function handleUserDeleted(evt: WebhookEvent) {
  if (evt.type !== 'user.deleted') return;

  const { id } = evt.data;

  if (!id) {
    webhookLogger.warn('missing_deletion_subject');
    return;
  }

  // A normal self-service closure has already removed the Clerk identifier.
  // An external deletion carries no proof of consent to forfeit a balance.
  const { holdExternalClosure } = await import('@/lib/direct-payments/closure');
  await db.transaction((tx) => holdExternalClosure(tx, id));
}
