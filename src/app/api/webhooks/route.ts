import { Webhook } from 'svix';
import { headers } from 'next/headers';
import { WebhookEvent } from '@clerk/nextjs/server';
import { NextResponse } from 'next/server';
import { db } from '@/db';
import { analyticsOutbox, authors, creditLedger } from '@/db/schema';
import { eq, and, isNull, sql } from 'drizzle-orm';
import { detectUserLocaleFromEmail } from '@/utils/locale-utils';
import { authorService } from '@/db/services';
import { clerkCreationTime, canRecoverSignUp, signUpOutboxEntry } from '@/lib/analytics/signup';
import { conversions } from '@/lib/openai-ads/events';
import { enqueueAdConversion } from '@/lib/openai-ads/outbox';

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
  } catch (err) {
    console.error('Error verifying webhook:', err);
    return new Response('Error occurred', { status: 400 });
  }

  const eventType = evt.type;
  console.log(`Webhook received: ${eventType}`);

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
      case 'session.created':
        console.log('Session created for user:', evt.data.user_id);
        break;
      default:
        console.log(`Unhandled webhook event: ${eventType}`);
    }
    return NextResponse.json({ message: 'Webhook processed successfully' });
  } catch (error) {
    console.error('Error processing webhook:', error);
    return new Response('Error processing webhook', { status: 500 });
  }
}

// NOTE: We (re)introduce a direct welcome email trigger here so that the email
// is sent immediately upon confirmed user + author creation, rather than
// relying on an external derivation cycle. This call is designed to be
// idempotent: notification-engine's /email/template endpoint supports
// (templateId, authorId) pairing for dedupe via ruleKey/entityId mapping.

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

  // Debug logging to see what Clerk sends
  console.log('[webhook.user.created] Event data:', {
    userId: id,
    hasPhoneNumbers: !!phone_numbers,
    phoneNumbersCount: phone_numbers?.length || 0,
    primaryPhoneNumberId: primary_phone_number_id,
    phoneNumbers: phone_numbers,
  });

  const primaryEmail = email_addresses.find((e) => e.id === evt.data.primary_email_address_id);
  if (!primaryEmail) {
    console.error('No primary email found for user:', id);
    return;
  }

  // Try to get primary phone, or fall back to first phone if primary is not set
  const primaryPhone = primary_phone_number_id
    ? phone_numbers?.find((p) => p.id === primary_phone_number_id)
    : phone_numbers?.[0]; // Fallback to first phone

  console.log('[webhook.user.created] Primary phone extraction:', {
    primaryPhoneNumberId: primary_phone_number_id,
    foundPrimaryPhone: !!primaryPhone,
    phoneNumber: primaryPhone?.phone_number,
    usedFallback: !primary_phone_number_id && !!primaryPhone,
  });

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

    console.log('[webhook.user.created] Existing author, updating with:', {
      authorId: existing[0].authorId,
      hasMobilePhone: !!updateData.mobilePhone,
      mobilePhone: updateData.mobilePhone,
    });

    await db.update(authors).set(updateData).where(eq(authors.clerkUserId, id));

    // Ensure initial credits exist (race-safe check)
    await ensureInitialCredits(existing[0].authorId);
    await ensureSignUpOutbox(id, existing[0].authorId, occurredAt, signUpMethod);
    console.log('Webhook user already existed, ensured initial credits:', id);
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

    console.log('[webhook.user.created] Creating author with data:', {
      clerkUserId: id,
      email: primaryEmail.email_address,
      hasMobilePhone: !!authorData.mobilePhone,
      mobilePhone: authorData.mobilePhone,
    });

    const author = await authorService.createAuthor(authorData);
    await ensureSignUpOutbox(id, author.authorId, occurredAt, signUpMethod);
    console.log(
      'User created in database via webhook service logic:',
      id,
      'email:',
      primaryEmail.email_address,
      'authorId:',
      author.authorId,
      'mobilePhone:',
      author.mobilePhone,
    );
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

      console.log('[webhook.user.created] Duplicate email, updating with:', {
        email: primaryEmail.email_address,
        hasMobilePhone: !!updateData.mobilePhone,
        mobilePhone: updateData.mobilePhone,
      });

      await db.update(authors).set(updateData).where(eq(authors.email, primaryEmail.email_address));
      // Fetch updated author to run credit guard
      const [updated] = await db
        .select({ authorId: authors.authorId })
        .from(authors)
        .where(eq(authors.clerkUserId, id));
      if (updated) {
        await ensureInitialCredits(updated.authorId);
        await ensureSignUpOutbox(id, updated.authorId, occurredAt, signUpMethod);
      }
      console.log(
        'Duplicate email on webhook, updated existing author and ensured credits for:',
        primaryEmail.email_address,
      );
      // No welcome email dispatch here; handled by user.updated heuristic.
    } else {
      console.error('Failed to create user via webhook:', err);
      throw err;
    }
  }
}

async function ensureInitialCredits(authorId: string) {
  // A replay or a relinked account must never receive a second registration gift.
  if (process.env.DIRECT_PAYMENTS_ENABLED === 'true') return;
  // Check if initialCredit already exists
  const existingInitial = await db
    .select({ id: creditLedger.id })
    .from(creditLedger)
    .where(
      and(eq(creditLedger.authorId, authorId), eq(creditLedger.creditEventType, 'initialCredit')),
    )
    .limit(1);
  if (existingInitial.length > 0) return; // Already initialized
  // Reuse pricingService logic via authorService path already handled normally; here just be safe.
  // We import dynamically to avoid circular import (pricingService imported indirectly in authorService)
  const { pricingService } = await import('@/db/services/pricing');
  const { creditService } = await import('@/db/services');
  const amount = await pricingService.getInitialAuthorCredits();
  if (amount > 0) {
    await creditService.initializeAuthorCredits(authorId, amount); // This function itself will become idempotent after our patch.
  }
}

// Fire-and-forget welcome email trigger with defensive error handling.
// Does not throw; logs failures. Idempotency is enforced by notification-engine
// using (templateId=welcome, authorId) mapping to a unique rule key.
// triggerWelcomeEmailSafe moved to separate module for testability.

async function handleUserUpdated(evt: WebhookEvent) {
  if (evt.type !== 'user.updated') return;

  const { id, email_addresses, first_name, last_name, phone_numbers, primary_phone_number_id } =
    evt.data;

  // Debug logging
  console.log('[webhook.user.updated] Event data:', {
    userId: id,
    hasPhoneNumbers: !!phone_numbers,
    phoneNumbersCount: phone_numbers?.length || 0,
    primaryPhoneNumberId: primary_phone_number_id,
    phoneNumbers: phone_numbers,
  });

  const primaryEmail = email_addresses.find(
    (email) => email.id === evt.data.primary_email_address_id,
  );

  if (!primaryEmail) {
    console.error('No primary email found for user:', id);
    return;
  }

  // Try to get primary phone, or fall back to first phone if primary is not set
  const primaryPhone = primary_phone_number_id
    ? phone_numbers?.find((p) => p.id === primary_phone_number_id)
    : phone_numbers?.[0]; // Fallback to first phone

  console.log('[webhook.user.updated] Primary phone extraction:', {
    primaryPhoneNumberId: primary_phone_number_id,
    foundPrimaryPhone: !!primaryPhone,
    phoneNumber: primaryPhone?.phone_number,
    usedFallback: !primary_phone_number_id && !!primaryPhone,
  });

  try {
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

    console.log('[webhook.user.updated] Updating author with data:', {
      clerkUserId: id,
      hasMobilePhone: !!updateData.mobilePhone,
      mobilePhone: updateData.mobilePhone,
    });

    const updateResult = await db
      .update(authors)
      .set(updateData)
      .where(eq(authors.clerkUserId, id)); // If no rows were updated, the clerkUserId might have changed
    // Try to find and update by email instead
    if ((updateResult.rowCount || 0) === 0) {
      console.log(
        'No user found with clerkUserId:',
        id,
        'trying to update by email:',
        primaryEmail.email_address,
      );

      const emailUpdateResult = await db
        .update(authors)
        .set({
          clerkUserId: id, // Update the clerkUserId
          displayName: newDisplayName,
          lastLoginAt: new Date(),
          ...(primaryPhone?.phone_number && { mobilePhone: primaryPhone.phone_number }),
        })
        .where(eq(authors.email, primaryEmail.email_address));

      if ((emailUpdateResult.rowCount || 0) > 0) {
        console.log('User updated by email - clerkUserId changed for:', primaryEmail.email_address);
      } else {
        console.warn('No user found with email:', primaryEmail.email_address, 'for update');
      }
    } else {
      console.log('User updated in database:', id);
    }
  } catch (error) {
    console.error('Error updating user in database:', error);
    throw error;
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
    console.error('No user ID found for deletion');
    return;
  }

  try {
    // Try deleting by clerkUserId first
    const deleteResult = await db.delete(authors).where(eq(authors.clerkUserId, id));

    if ((deleteResult.rowCount || 0) > 0) {
      console.log('User deleted from database:', id);
    } else {
      console.warn('No user found with clerkUserId:', id, 'for deletion');
      // Note: For deletion, we don't try to delete by email as that could be dangerous
      // without additional verification from the webhook payload
    }
  } catch (error) {
    console.error('Error deleting user from database:', error);
    throw error;
  }
}
