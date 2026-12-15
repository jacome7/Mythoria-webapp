import { NextResponse } from 'next/server';
import { auth, clerkClient } from '@clerk/nextjs/server';
import { randomUUID } from 'node:crypto';
import {
  referralAssignments,
  referralCommissions,
  referralCustomers,
  referralOutbox,
  referralVisits,
} from '@/db/schema/referrals';
import { db } from '@/db';
import {
  authors,
  trustpilotReviewPermissions,
  directOrders,
  printRequests,
  printFulfillments,
  stories,
  addresses,
  events,
  shareLinks,
  storyCollaborators,
  storyVersions,
  paymentMethods,
  paymentOrders,
  paymentEvents,
  characters,
  writingPersonas,
  aiEdits,
  chapters,
  analyticsAttributions,
  analyticsOutbox,
  adConversionOutbox,
  productGenerationRequests,
  storyRatings,
  promotionCodes,
  keyInvoiceCustomers,
} from '@/db/schema';
import { eq, inArray } from 'drizzle-orm';

import {
  closureConsent,
  settleAccountClosure,
  financialEvidence,
} from '@/lib/direct-payments/closure';
import { directHttpError } from '@/lib/direct-payments/http';
import { requireSameOrigin } from '@/lib/referrals/http';
export async function DELETE(request: Request) {
  try {
    const { userId } = await auth();
    if (!userId) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    requireSameOrigin(request);
    const consent = closureConsent.parse(await request.json());
    if (consent.expectedUserId !== userId)
      return NextResponse.json({ error: 'account_unavailable' }, { status: 409 });

    // Get the author record first to verify ownership
    const [author] = await db
      .select({ authorId: authors.authorId })
      .from(authors)
      .where(eq(authors.clerkUserId, userId))
      .limit(1);
    if (!author) {
      if (consent.expectedBalanceCents !== 0)
        return NextResponse.json({ error: 'balance_changed' }, { status: 409 });
      const clerk = await clerkClient();
      await clerk.users.deleteUser(userId);
      return NextResponse.json({ message: 'Account successfully deleted' });
    }

    // Start a transaction to ensure all data is deleted atomically
    await db.transaction(async (tx) => {
      await settleAccountClosure(tx, author.authorId, userId, consent.expectedBalanceCents);
      // Get all story IDs for this author
      const userStories = await tx
        .select({ storyId: stories.storyId })
        .from(stories)
        .where(eq(stories.authorId, author.authorId));

      const storyIds = userStories.map((s) => s.storyId);

      // Delete related data if there are stories
      if (storyIds.length > 0) {
        // Delete share links
        await tx.delete(shareLinks).where(inArray(shareLinks.storyId, storyIds));

        // Delete story versions
        await tx.delete(storyVersions).where(inArray(storyVersions.storyId, storyIds));
      }

      // Delete story collaborators
      await tx.delete(storyCollaborators).where(eq(storyCollaborators.userId, author.authorId));

      // Delete events
      await tx.delete(events).where(eq(events.authorId, author.authorId));

      // Only terminal orders with no receipt pending reach this point. Preserve amounts and dispatch references.
      await tx
        .update(printFulfillments)
        .set({ shippingSnapshot: { anonymized: true }, emailVariables: { anonymized: true } })
        .where(eq(printFulfillments.authorId, author.authorId));
      await tx
        .update(printRequests)
        .set({ pdfUrl: '', shippingId: null })
        .where(eq(printRequests.authorId, author.authorId));
      // Delete addresses
      await tx
        .delete(trustpilotReviewPermissions)
        .where(eq(trustpilotReviewPermissions.authorId, author.authorId));
      await tx.delete(addresses).where(eq(addresses.authorId, author.authorId));

      // Delete stories (this will cascade to many related tables)
      await tx.delete(stories).where(eq(stories.authorId, author.authorId));
      await tx.delete(chapters).where(eq(chapters.authorId, author.authorId));
      await tx.delete(characters).where(eq(characters.authorId, author.authorId));
      await tx.delete(writingPersonas).where(eq(writingPersonas.authorId, author.authorId));
      await tx.delete(aiEdits).where(eq(aiEdits.authorId, author.authorId));
      // Purchases of other authors' public books survive the story cascade.
      await tx
        .update(productGenerationRequests)
        .set({
          userId: null,
          clientId: null,
          sessionId: null,
          attributionId: null,
          consent: null,
          pageLocation: null,
          pageReferrer: null,
          adContext: null,
        })
        .where(eq(productGenerationRequests.authorId, author.authorId));
      await tx.delete(adConversionOutbox).where(eq(adConversionOutbox.authorId, author.authorId));
      await tx.delete(analyticsOutbox).where(eq(analyticsOutbox.authorId, author.authorId));
      await tx
        .delete(analyticsAttributions)
        .where(eq(analyticsAttributions.authorId, author.authorId));
      await tx
        .update(storyRatings)
        .set({ userId: null })
        .where(eq(storyRatings.userId, author.authorId));
      await tx
        .update(promotionCodes)
        .set({ referrerAuthorId: null })
        .where(eq(promotionCodes.referrerAuthorId, author.authorId));

      // Preserve an anonymized financial subject so existing non-null financial
      // foreign keys remain compatible across services during additive rollout.
      // The Clerk identity is removed; this tombstone cannot authenticate.
      await tx
        .update(referralAssignments)
        .set({
          authorId: null,
          endedAt: new Date(),
          endedReason: 'account_closed',
          changedByActorId: 'deleted-account',
        })
        .where(eq(referralAssignments.authorId, author.authorId));
      await tx
        .update(referralCommissions)
        .set({ customerAuthorId: null })
        .where(eq(referralCommissions.customerAuthorId, author.authorId));
      await tx
        .update(referralCustomers)
        .set({ authorId: null })
        .where(eq(referralCustomers.authorId, author.authorId));
      await tx
        .update(referralVisits)
        .set({ linkedAuthorId: null })
        .where(eq(referralVisits.linkedAuthorId, author.authorId));
      await tx
        .update(paymentMethods)
        .set({
          billingDetails: null,
          providerRef: 'deleted',
          brand: null,
          last4: null,
          expMonth: null,
          expYear: null,
        })
        .where(eq(paymentMethods.authorId, author.authorId));
      await tx
        .update(keyInvoiceCustomers)
        .set({ email: null, phone: null })
        .where(eq(keyInvoiceCustomers.authorId, author.authorId));
      // Fiscal identity stays in the fiscal archive; operational order metadata
      // retains only the provider references needed for reconciliation.
      await tx
        .update(directOrders)
        .set({ returnUrl: null })
        .where(eq(directOrders.authorId, author.authorId));
      const orders = await tx
        .select()
        .from(paymentOrders)
        .where(eq(paymentOrders.authorId, author.authorId));
      for (const order of orders) {
        const evidence = await tx
          .select()
          .from(paymentEvents)
          .where(eq(paymentEvents.orderId, order.orderId));
        for (const event of evidence)
          await tx
            .update(paymentEvents)
            .set({ data: financialEvidence(event.data) })
            .where(eq(paymentEvents.eventId, event.eventId));
        await tx
          .update(paymentOrders)
          .set({ metadata: financialEvidence(order.metadata) })
          .where(eq(paymentOrders.orderId, order.orderId));
      }
      const tombstone = randomUUID();
      await tx
        .update(authors)
        .set({
          clerkUserId: `deleted:${tombstone}`,
          displayName: 'Deleted account',
          email: `${tombstone}@anonymized.invalid`,
          accountClosedAt: new Date(),
          fiscalNumber: null,
          mobilePhone: null,
          gender: null,
          literaryAge: null,
          primaryGoals: [],
          primaryGoalOther: null,
          audiences: [],
          interests: [],
          countryOfOrigin: null,
          lastLoginAt: null,
          acquisitionCampaignRecipientId: null,
          emailStatus: 'unsub',
          notificationPreference: 'essential',
        })
        .where(eq(authors.authorId, author.authorId));
      await tx
        .insert(referralOutbox)
        .values({
          kind: 'account-deletion',
          dedupeKey: `account-deletion:${author.authorId}`,
          payload: { clerkUserId: userId },
        })
        .onConflictDoNothing();
    }); // Delete user from Clerk
    const clerk = await clerkClient();
    await clerk.users.deleteUser(userId);

    return NextResponse.json({ message: 'Account successfully deleted' }, { status: 200 });
  } catch (error) {
    return directHttpError(error);
  }
}
