import { db } from './index';
import { getActiveReferral, referralLock } from './services/referrals';
import { referralFlags } from '@/lib/referrals/policy';
import {
  authors,
  stories,
  shareLinks,
  storyCollaborators,
  characters,
  storyCharacters,
  creditLedger,
  authorCreditBalances,
  storyRatings,
  aiEdits,
  chapters,
  printRequests,
  promotionCodes,
  promotionCodeRedemptions,
  analyticsOutbox,
} from './schema';
import { eq, and, or, count, desc, sql, asc, max } from 'drizzle-orm';
import { ClerkUserForSync } from '@/types/clerk';
import { clerkCreationTime, canRecoverSignUp, signUpOutboxEntry } from '@/lib/analytics/signup';
import { conversions } from '@/lib/openai-ads/events';
import { enqueueAdConversion } from '@/lib/openai-ads/outbox';
import { pricingService } from './services/pricing';
import { CharacterRole, CharacterAge, isValidCharacterAge } from '../types/character-enums';
import { toAbsoluteImageUrl, toRelativeImagePath } from '../utils/image-url';
import { normalizeLocale, detectUserLocaleFromEmail } from '@/utils/locale-utils';
import { generateSlug, ensureUniqueSlug } from '@/lib/slug';
import {
  isSearchIndexableStory,
  validatePublicStoryIndexability,
  type PublicStoryValidationCode,
  type SearchIndexableStory,
} from '@/lib/story-seo';
import { GraphicalStyle } from '@/types/story-enums';
import {
  assertEditableStoryCharacters,
  assertReusableCharacterReadyForUpdate,
  PremiumBookSelectionError,
} from '@/lib/premium-children-book/selection';
import { hasPremiumBookMarker } from '@/lib/premium-children-book/contract';
import { loadPublishedPremiumBook } from '@/lib/premium-children-book/storage';

// Export payment service
export { paymentService } from './services/payment';
export { fiscalDocumentService } from './services/fiscal-documents';
export { creditPackagesService } from './services/credit-packages';
export { blogService } from './services/blog';
export { faqService } from './services/faq';

const publishedPremiumBook = sql<boolean>`(
  "stories"."features"->'premiumBook'->>'type' = 'premium_children' and
  "stories"."features"->'premiumBook'->>'version' = '1' and
  "stories"."features"->'premiumBook'->>'state' = 'published'
)`;
const publicStoryCover = sql<string | null>`case when ${publishedPremiumBook}
  then '/api/stories/' || "stories"."story_id" || '/premium/front'
  else "stories"."cover_uri" end`;
const meaningfulStoryContent = sql<boolean>`coalesce(${publishedPremiumBook}, false) or exists (
  select 1 from "chapters" as "seo_chapters"
  where "seo_chapters"."story_id" = "stories"."story_id"
    and length(trim(regexp_replace("seo_chapters"."html_content", '<[^>]+>', ' ', 'g'))) >= 200
)`;

const publicStorySeoSelection = {
  storyId: stories.storyId,
  title: stories.title,
  synopsis: stories.synopsis,
  coverUri: publicStoryCover,
  storyLanguage: stories.storyLanguage,
  slug: stories.slug,
  isPublic: stories.isPublic,
  isFeatured: stories.isFeatured,
  status: stories.status,
  createdAt: stories.createdAt,
  updatedAt: stories.updatedAt,
  hasMeaningfulContent: meaningfulStoryContent,
};

export class PublicStoryValidationError extends Error {
  readonly code = 'PUBLIC_STORY_NOT_INDEXABLE';

  constructor(readonly missing: PublicStoryValidationCode[]) {
    super(`Public story is missing required publishing fields: ${missing.join(', ')}`);
    this.name = 'PublicStoryValidationError';
  }
}

async function loadStoryIndexabilityData(storyId: string): Promise<SearchIndexableStory | null> {
  const [story] = await db
    .select(publicStorySeoSelection)
    .from(stories)
    .where(eq(stories.storyId, storyId))
    .limit(1);
  return story ?? null;
}

async function assertPublicStoryIndexability(
  storyId: string,
  overrides: Partial<SearchIndexableStory> = {},
): Promise<void> {
  const current = await loadStoryIndexabilityData(storyId);
  if (!current) throw new PublicStoryValidationError(['not_public']);
  if (current.coverUri === `/api/stories/${storyId}/premium/front`) {
    const [story] = await db
      .select({ features: stories.features, ownerId: stories.authorId })
      .from(stories)
      .where(eq(stories.storyId, storyId));
    if (!story || !(await loadPublishedPremiumBook(storyId, story.ownerId, story.features))) {
      throw new PublicStoryValidationError(['missing_cover']);
    }
  }
  const validation = validatePublicStoryIndexability({ ...current, ...overrides });
  if (!validation.valid) throw new PublicStoryValidationError(validation.missing);
}

function postgresError(error: unknown): { code?: string; constraint?: string; message?: string } {
  if (typeof error !== 'object' || error === null) return {};
  const failure = error as {
    code?: string;
    constraint?: string;
    message?: string;
    cause?: { code?: string; constraint?: string; message?: string };
  };
  return failure.cause?.code ? failure.cause : failure;
}

async function retryAuthorCreation<T>(create: () => Promise<T>): Promise<T> {
  const retries = 2;
  for (let retry = 0; ; retry += 1) {
    try {
      return await create();
    } catch (error) {
      if (retry === retries || postgresError(error).code !== '40P01') throw error;
    }
  }
}

// Author operations
export const authorService = {
  async createAuthor(authorData: {
    clerkUserId: string;
    email: string;
    displayName: string;
    preferredLocale?: string;
    mobilePhone?: string;
    signUpMethod?: string;
    clerkCreatedAt?: number | Date;
  }) {
    const normalizedLocale = normalizeLocale(authorData.preferredLocale);
    const initialCredits =
      process.env.DIRECT_PAYMENTS_ENABLED === 'true'
        ? null
        : await pricingService.getInitialAuthorCredits();
    return db.transaction(async (tx) => {
      const [author] = await tx
        .insert(authors)
        .values({
          clerkUserId: authorData.clerkUserId,
          email: authorData.email,
          displayName: authorData.displayName,
          preferredLocale: normalizedLocale,
          ...(authorData.mobilePhone && { mobilePhone: authorData.mobilePhone }),
        })
        .returning();

      if (initialCredits === null) {
        const { grantDirectRegistrationAllowances } = await import('@/lib/direct-payments');
        await grantDirectRegistrationAllowances(author.authorId, tx);
      } else {
        await tx.insert(creditLedger).values({
          authorId: author.authorId,
          amount: initialCredits,
          creditEventType: 'initialCredit',
          idempotencyKey: `initial_credit:${authorData.clerkUserId}`,
        });
        await tx.insert(authorCreditBalances).values({
          authorId: author.authorId,
          totalCredits: initialCredits,
          lastUpdated: new Date(),
        });
      }
      const occurredAt = clerkCreationTime(authorData.clerkCreatedAt);
      if (canRecoverSignUp(occurredAt)) {
        await tx
          .insert(analyticsOutbox)
          .values({
            ...signUpOutboxEntry(authorData.clerkUserId, occurredAt),
            authorId: author.authorId,
            params: { method: authorData.signUpMethod || 'unknown' },
          })
          .onConflictDoNothing({ target: analyticsOutbox.dedupeKey });
        // No browser context in the Clerk webhook: delivery enriches it from the attribution.
        await enqueueAdConversion(tx, {
          conversion: conversions.registrationCompleted(authorData.clerkUserId),
          authorId: author.authorId,
          adContext: null,
          occurredAt,
        });
      }

      return author;
    });
  },
  async syncUserOnSignIn(clerkUser: ClerkUserForSync) {
    const currentTime = new Date();

    // Try to find existing user by clerkUserId first
    const existingAuthor = await this.getAuthorByClerkId(clerkUser.id);

    if (existingAuthor) {
      // User exists, update lastLoginAt
      const [updatedAuthor] = await db
        .update(authors)
        .set({ lastLoginAt: currentTime })
        .where(eq(authors.clerkUserId, clerkUser.id))
        .returning();

      return updatedAuthor;
    } else {
      // User doesn't exist, try to create new user
      const primaryEmail = clerkUser.emailAddresses?.find(
        (email) => email.id === clerkUser.primaryEmailAddressId,
      );

      // Try to get primary phone, or fall back to first phone if primary is not set
      const primaryPhone = clerkUser.primaryPhoneNumberId
        ? clerkUser.phoneNumbers?.find((phone) => phone.id === clerkUser.primaryPhoneNumberId)
        : clerkUser.phoneNumbers?.[0]; // Fallback to first phone

      const email = primaryEmail?.emailAddress || clerkUser.emailAddresses?.[0]?.emailAddress || '';
      const detectedLocale = detectUserLocaleFromEmail(email);
      const newAuthorData = {
        clerkUserId: clerkUser.id,
        email,
        displayName: this.buildDisplayName(clerkUser),
        lastLoginAt: currentTime,
        createdAt: currentTime,
        preferredLocale: normalizeLocale(detectedLocale),
        ...(primaryPhone?.phoneNumber && { mobilePhone: primaryPhone.phoneNumber }),
      };

      try {
        const initialCredits =
          process.env.DIRECT_PAYMENTS_ENABLED === 'true'
            ? null
            : await pricingService.getInitialAuthorCredits();
        return await retryAuthorCreation(() =>
          db.transaction(async (tx) => {
            const [created] = await tx.insert(authors).values(newAuthorData).returning();
            if (initialCredits === null) {
              const { grantDirectRegistrationAllowances } = await import('@/lib/direct-payments');
              await grantDirectRegistrationAllowances(created.authorId, tx);
            } else {
              await tx.insert(creditLedger).values({
                authorId: created.authorId,
                amount: initialCredits,
                creditEventType: 'initialCredit',
                idempotencyKey: `initial_credit:${clerkUser.id}`,
              });
              await tx.insert(authorCreditBalances).values({
                authorId: created.authorId,
                totalCredits: initialCredits,
                lastUpdated: new Date(),
              });
            }
            const occurredAt = clerkCreationTime(clerkUser.createdAt, currentTime);
            if (canRecoverSignUp(occurredAt, currentTime)) {
              await tx
                .insert(analyticsOutbox)
                .values({
                  ...signUpOutboxEntry(clerkUser.id, occurredAt),
                  authorId: created.authorId,
                })
                .onConflictDoNothing({ target: analyticsOutbox.dedupeKey });
              await enqueueAdConversion(tx, {
                conversion: conversions.registrationCompleted(clerkUser.id),
                authorId: created.authorId,
                adContext: null,
                occurredAt,
              });
            }
            return created;
          }),
        );
      } catch (error: unknown) {
        const { code, constraint, message } = postgresError(error);
        if (code === '23505' && constraint === 'authors_clerk_user_id_unique') {
          // Another signup transaction committed this account while we were creating it.
          const [author] = await db
            .update(authors)
            .set({ lastLoginAt: currentTime })
            .where(eq(authors.clerkUserId, clerkUser.id))
            .returning();
          if (author) return author;
        }

        const isDuplicateEmail =
          (code === '23505' && constraint === 'authors_email_unique') ||
          message?.includes(
            'duplicate key value violates unique constraint "authors_email_unique"',
          );
        if (!isDuplicateEmail) throw error;

        // Update an existing user signing in through a different OAuth provider.
        const [updatedAuthor] = await db
          .update(authors)
          .set({
            clerkUserId: clerkUser.id,
            displayName: newAuthorData.displayName,
            lastLoginAt: currentTime,
            preferredLocale: newAuthorData.preferredLocale,
            ...(newAuthorData.mobilePhone && { mobilePhone: newAuthorData.mobilePhone }),
          })
          .where(eq(authors.email, newAuthorData.email))
          .returning();
        return updatedAuthor;
      }
    }
  },

  buildDisplayName(clerkUser: ClerkUserForSync) {
    // Try to build display name from available information
    if (clerkUser.firstName || clerkUser.lastName) {
      return `${clerkUser.firstName || ''} ${clerkUser.lastName || ''}`.trim();
    }

    if (clerkUser.username) {
      return clerkUser.username;
    }
    // Fallback to email prefix
    const primaryEmail = clerkUser.emailAddresses?.find(
      (email) => email.id === clerkUser.primaryEmailAddressId,
    );
    const email = primaryEmail?.emailAddress || clerkUser.emailAddresses?.[0]?.emailAddress;

    if (email) {
      return email.split('@')[0];
    }

    return '';
  },

  async getAuthorById(authorId: string) {
    const [author] = await db.select().from(authors).where(eq(authors.authorId, authorId));
    return author;
  },

  async getAuthorByClerkId(clerkUserId: string): Promise<typeof authors.$inferSelect | undefined> {
    const [author] = await db.select().from(authors).where(eq(authors.clerkUserId, clerkUserId));
    return author;
  },

  async getAuthorByEmail(email: string) {
    const [author] = await db.select().from(authors).where(eq(authors.email, email));
    return author;
  },
  async getAllAuthors() {
    return await db.select().from(authors);
  },

  async getTotalAuthorsCount() {
    const result = await db.select({ value: count() }).from(authors);
    return result[0]?.value || 0;
  },

  async getAuthorCreditBalance(authorId: string) {
    return await creditService.getAuthorCreditBalance(authorId);
  },
};

// Story operations
export class StoryDraftOwnershipError extends Error {
  constructor() {
    super('Story not found');
    this.name = 'StoryDraftOwnershipError';
  }
}

export const storyService = {
  async createStory(storyData: {
    storyId?: string;
    title: string;
    authorId: string;
    plotDescription?: string;
    storyLanguage?: string;
    synopsis?: string;
    customAuthor?: string;
    dedicationMessage?: string;
    status?: 'temporary' | 'draft' | 'writing' | 'published';
  }) {
    return db.transaction(async (tx) => {
      let snapshot = {};
      if (referralFlags().program) {
        await referralLock(tx, `customer:${storyData.authorId}`);
        const active = await getActiveReferral(storyData.authorId, tx);
        if (active?.owner.status === 'active')
          snapshot = {
            referralAssignmentId: active.assignment.assignmentId,
            referralOwnerId: active.owner.referralOwnerId,
            referralCodeSnapshot: active.code.code,
          };
      }
      const insert = tx.insert(stories).values({ ...storyData, ...snapshot });
      const [story] = await (
        storyData.storyId ? insert.onConflictDoNothing({ target: stories.storyId }) : insert
      ).returning();
      if (!story && storyData.storyId) {
        const [existing] = await tx
          .select()
          .from(stories)
          .where(
            and(eq(stories.storyId, storyData.storyId), eq(stories.authorId, storyData.authorId)),
          );
        if (!existing || existing.authorId !== storyData.authorId)
          throw new StoryDraftOwnershipError();
        return existing;
      }
      return story;
    });
  },

  async getStoryById(storyId: string) {
    const [story] = await db.select().from(stories).where(eq(stories.storyId, storyId));
    if (!story) return story;

    return {
      ...story,
      featureImageUri: toAbsoluteImageUrl(story.featureImageUri),
    };
  },

  async getStoryBySlug(slug: string) {
    const [story] = await db.select().from(stories).where(eq(stories.slug, slug));
    if (!story) return story;

    return {
      ...story,
      featureImageUri: toAbsoluteImageUrl(story.featureImageUri),
    };
  },

  async getPublicStorySeoData(slug: string) {
    const [story] = await db
      .select({
        ...publicStorySeoSelection,
        plotDescription: stories.plotDescription,
        authorName: authors.displayName,
      })
      .from(stories)
      .leftJoin(authors, eq(authors.authorId, stories.authorId))
      .where(and(eq(stories.slug, slug), eq(stories.isPublic, true)))
      .limit(1);

    return story ?? null;
  },

  async getStoriesByAuthor(authorId: string) {
    const storyResults = await db.select().from(stories).where(eq(stories.authorId, authorId));

    return storyResults.map((story) => ({
      ...story,
      featureImageUri: toAbsoluteImageUrl(story.featureImageUri),
    }));
  },
  async getPublishedStories() {
    const result = await db.select().from(stories).where(eq(stories.status, 'published'));
    return result.filter((story) => !hasPremiumBookMarker(story.features));
  },
  async getFeaturedPublicStories(filters?: {
    targetAudience?: string;
    graphicalStyle?: string;
    storyLanguage?: string;
  }) {
    const conditions = [eq(stories.isPublic, true), eq(stories.isFeatured, true)];

    if (filters) {
      if (filters.targetAudience) {
        conditions.push(
          eq(
            stories.targetAudience,
            filters.targetAudience as
              | 'children_0-2'
              | 'children_3-6'
              | 'children_7-10'
              | 'children_11-14'
              | 'young_adult_15-17'
              | 'adult_18+'
              | 'all_ages',
          ),
        );
      }
      if (filters.graphicalStyle) {
        conditions.push(eq(stories.graphicalStyle, filters.graphicalStyle as GraphicalStyle));
      }
      if (filters.storyLanguage) {
        conditions.push(eq(stories.storyLanguage, filters.storyLanguage));
      }
    }

    // First get the stories with their average ratings
    const ratingsSubquery = db
      .select({
        storyId: storyRatings.storyId,
        averageRating: sql<number>`ROUND(AVG(CAST(${storyRatings.rating}::text AS INTEGER)), 1)`.as(
          'average_rating',
        ),
        ratingCount: count(storyRatings.ratingId).as('rating_count'),
      })
      .from(storyRatings)
      .groupBy(storyRatings.storyId)
      .as('ratings_data');
    const result = await db
      .select({
        storyId: stories.storyId,
        title: stories.title,
        slug: stories.slug,
        featureImageUri: stories.featureImageUri,
        author: authors.displayName,
        createdAt: stories.createdAt,
        targetAudience: stories.targetAudience,
        graphicalStyle: stories.graphicalStyle,
        storyLanguage: stories.storyLanguage,
        synopsis: stories.synopsis,
        coverUri: publicStoryCover,
        status: stories.status,
        isPublic: stories.isPublic,
        isFeatured: stories.isFeatured,
        updatedAt: stories.updatedAt,
        hasMeaningfulContent: meaningfulStoryContent,
        averageRating: ratingsSubquery.averageRating,
        ratingCount: ratingsSubquery.ratingCount,
      })
      .from(stories)
      .innerJoin(authors, eq(stories.authorId, authors.authorId))
      .leftJoin(ratingsSubquery, eq(stories.storyId, ratingsSubquery.storyId))
      .where(and(...conditions))
      .orderBy(desc(stories.createdAt)); // Convert string rating to number and ensure proper types
    return result.filter(isSearchIndexableStory).map((story) => ({
      ...story,
      featureImageUri: toAbsoluteImageUrl(story.featureImageUri),
      averageRating: story.averageRating
        ? parseFloat(story.averageRating as unknown as string)
        : null,
      ratingCount: story.ratingCount || 0,
    }));
  },

  async getIndexablePublicStoriesForSitemap() {
    const result = await db
      .select({
        ...publicStorySeoSelection,
        author: authors.displayName,
        featureImageUri: stories.featureImageUri,
      })
      .from(stories)
      .leftJoin(authors, eq(stories.authorId, authors.authorId))
      .where(eq(stories.isPublic, true))
      .orderBy(desc(stories.updatedAt));

    return result.filter(isSearchIndexableStory).map((story) => ({
      ...story,
      featureImageUri: toAbsoluteImageUrl(story.featureImageUri),
    }));
  },

  async auditPublicStoryIndexability() {
    const publicStories = await db
      .select(publicStorySeoSelection)
      .from(stories)
      .where(eq(stories.isPublic, true))
      .orderBy(asc(stories.createdAt));

    return publicStories.flatMap((story) => {
      const validation = validatePublicStoryIndexability(story);
      return validation.valid
        ? []
        : [{ storyId: story.storyId, slug: story.slug, missing: validation.missing }];
    });
  },

  async getTotalStoriesCount() {
    const result = await db.select({ value: count() }).from(stories);
    return result[0]?.value || 0;
  },
  async updateStory(storyId: string, updates: Partial<typeof stories.$inferInsert>) {
    if (updates.isPublic === true) {
      await assertPublicStoryIndexability(storyId, {
        isPublic: true,
        ...(updates.status !== undefined ? { status: updates.status } : {}),
        ...(updates.slug !== undefined ? { slug: updates.slug } : {}),
        ...(updates.title !== undefined ? { title: updates.title } : {}),
        ...(updates.synopsis !== undefined ? { synopsis: updates.synopsis } : {}),
        ...(updates.coverUri !== undefined ? { coverUri: updates.coverUri } : {}),
        ...(updates.storyLanguage !== undefined ? { storyLanguage: updates.storyLanguage } : {}),
      });
    }
    // Convert any image URLs to relative paths for storage
    const processedUpdates = {
      ...updates,
      ...(updates.featureImageUri !== undefined && {
        featureImageUri: toRelativeImagePath(updates.featureImageUri),
      }),
    };

    const [story] = await db
      .update(stories)
      .set(processedUpdates)
      .where(
        and(
          eq(stories.storyId, storyId),
          sql`(not coalesce(${stories.features} ? 'premiumBook', false) or
            (${stories.features}->'premiumBook'->>'state' = 'draft'
              and ${stories.features}->'premiumBook'->>'version' = '1'
              and ${stories.features}->'premiumBook'->>'type' = 'premium_children'))`,
        ),
      )
      .returning();
    if (!story) throw new PremiumBookSelectionError('book_type_locked');

    return {
      ...story,
      featureImageUri: toAbsoluteImageUrl(story.featureImageUri),
    };
  },

  async getShareState(
    storyId: string,
    actorAuthorId: string,
    options?: {
      includeRevoked?: boolean;
      includeExpired?: boolean;
    },
  ) {
    const [story] = await db
      .select({
        storyId: stories.storyId,
        authorId: stories.authorId,
        title: stories.title,
        slug: stories.slug,
        isPublic: stories.isPublic,
        updatedAt: stories.updatedAt,
        features: stories.features,
        status: stories.status,
      })
      .from(stories)
      .leftJoin(storyCollaborators, eq(storyCollaborators.storyId, stories.storyId))
      .where(
        and(
          eq(stories.storyId, storyId),
          or(
            eq(stories.authorId, actorAuthorId),
            and(
              eq(storyCollaborators.userId, actorAuthorId),
              eq(storyCollaborators.role, 'editor'),
            ),
          ),
        ),
      )
      .limit(1);

    if (!story) {
      return null;
    }
    const { features, status, ...shareableStory } = story;
    const premium = hasPremiumBookMarker(features);
    if (premium && (story.authorId !== actorAuthorId || status !== 'published')) return null;

    const rawLinks = await db
      .select({
        id: shareLinks.id,
        storyId: shareLinks.storyId,
        accessLevel: shareLinks.accessLevel,
        expiresAt: shareLinks.expiresAt,
        revoked: shareLinks.revoked,
        createdAt: shareLinks.createdAt,
        updatedAt: shareLinks.updatedAt,
      })
      .from(shareLinks)
      .where(eq(shareLinks.storyId, storyId))
      .orderBy(desc(shareLinks.createdAt));

    const now = Date.now();
    const includeRevoked = options?.includeRevoked ?? false;
    const includeExpired = options?.includeExpired ?? false;

    const links = rawLinks.filter((link) => {
      const notRevoked = includeRevoked || !link.revoked;
      const notExpired = includeExpired || new Date(link.expiresAt).getTime() > now;
      return notRevoked && notExpired;
    });

    return {
      story: shareableStory,
      ...(premium ? { viewOnly: true } : {}),
      links,
    };
  },

  async createShareLink(
    storyId: string,
    actorAuthorId: string,
    options: {
      accessLevel: 'view' | 'edit';
      expiresInDays: number;
    },
  ) {
    const access = await this.getShareState(storyId, actorAuthorId, {
      includeRevoked: true,
      includeExpired: true,
    });
    if (!access || (access.viewOnly && options.accessLevel === 'edit')) {
      return null;
    }

    const expiresAt = new Date();
    expiresAt.setDate(expiresAt.getDate() + options.expiresInDays);

    const [link] = await db
      .insert(shareLinks)
      .values({
        storyId,
        accessLevel: options.accessLevel,
        expiresAt,
        revoked: false,
      })
      .returning({
        id: shareLinks.id,
        storyId: shareLinks.storyId,
        accessLevel: shareLinks.accessLevel,
        expiresAt: shareLinks.expiresAt,
        revoked: shareLinks.revoked,
        createdAt: shareLinks.createdAt,
        updatedAt: shareLinks.updatedAt,
      });

    return link;
  },

  async setPublicVisibility(storyId: string, actorAuthorId: string, isPublic: boolean) {
    const access = await this.getShareState(storyId, actorAuthorId, {
      includeRevoked: true,
      includeExpired: true,
    });
    if (!access) {
      return null;
    }

    let slug = access.story.slug;
    if (isPublic && !slug) {
      const baseSlug = generateSlug(access.story.title);
      slug = await ensureUniqueSlug(baseSlug, async (testSlug) => {
        const existing = await db.select().from(stories).where(eq(stories.slug, testSlug)).limit(1);
        return existing.length > 0;
      });
    }

    if (isPublic) {
      await assertPublicStoryIndexability(storyId, { isPublic: true, slug });
    }

    const [story] = await db
      .update(stories)
      .set({
        isPublic,
        ...(isPublic ? { slug } : {}),
        ...(isPublic ? { publishedAt: sql`coalesce(${stories.publishedAt}, now())` } : {}),
        updatedAt: new Date(),
      })
      .where(eq(stories.storyId, storyId))
      .returning({
        storyId: stories.storyId,
        title: stories.title,
        slug: stories.slug,
        isPublic: stories.isPublic,
        updatedAt: stories.updatedAt,
      });

    return story ?? null;
  },

  async revokeShareLinks(
    storyId: string,
    actorAuthorId: string,
    options: {
      linkId?: string;
      revokeAll?: boolean;
      disablePublic?: boolean;
    },
  ) {
    const access = await this.getShareState(storyId, actorAuthorId, {
      includeRevoked: true,
      includeExpired: true,
    });
    if (!access) {
      return null;
    }

    let revokedCount = 0;
    if (options.revokeAll) {
      const revoked = await db
        .update(shareLinks)
        .set({
          revoked: true,
          updatedAt: new Date(),
        })
        .where(eq(shareLinks.storyId, storyId))
        .returning({ id: shareLinks.id });
      revokedCount = revoked.length;
    } else if (options.linkId) {
      const revoked = await db
        .update(shareLinks)
        .set({
          revoked: true,
          updatedAt: new Date(),
        })
        .where(and(eq(shareLinks.id, options.linkId), eq(shareLinks.storyId, storyId)))
        .returning({ id: shareLinks.id });
      revokedCount = revoked.length;
    }

    let visibilityUpdated = false;
    if (options.disablePublic && access.story.isPublic) {
      await db
        .update(stories)
        .set({
          isPublic: false,
          updatedAt: new Date(),
        })
        .where(eq(stories.storyId, storyId));
      visibilityUpdated = true;
    }

    return {
      revokedCount,
      visibilityUpdated,
    };
  },

  async deleteStory(storyId: string) {
    await db.delete(stories).where(eq(stories.storyId, storyId));
  },
};

export const printRequestService = {
  async getLatestByStoryAndAuthor(storyId: string, authorId: string) {
    const [request] = await db
      .select()
      .from(printRequests)
      .where(and(eq(printRequests.storyId, storyId), eq(printRequests.authorId, authorId)))
      .orderBy(desc(printRequests.requestedAt))
      .limit(1);

    return request ?? null;
  },
};

// Character operations
export const characterService = {
  async createCharacter(characterData: {
    name: string;
    authorId?: string;
    type?: string;
    role?: CharacterRole | null;
    age?: string | null;
    traits?: string[];
    characteristics?: string;
    physicalDescription?: string;
    photoUrl?: string;
    photoGcsUri?: string;
  }) {
    // Only validate age, type is now free text
    const validatedData = {
      ...characterData,
      type: characterData.type || undefined, // Accept any string for type
      age:
        characterData.age && isValidCharacterAge(characterData.age)
          ? (characterData.age as CharacterAge)
          : undefined,
      photoUrl: toRelativeImagePath(characterData.photoUrl),
      photoGcsUri: characterData.photoGcsUri || undefined,
    };

    console.log('[characterService.createCharacter] Input type:', characterData.type);
    console.log('[characterService.createCharacter] Validated type:', validatedData.type);

    const [character] = await db.insert(characters).values(validatedData).returning();
    console.log('[characterService.createCharacter] Created character with type:', character.type);

    return {
      ...character,
      photoUrl: toAbsoluteImageUrl(character.photoUrl),
    };
  },

  async getCharactersByAuthor(authorId: string) {
    const characterResults = await db
      .select()
      .from(characters)
      .where(eq(characters.authorId, authorId))
      .orderBy(desc(characters.createdAt));

    return characterResults.map((character) => ({
      ...character,
      photoUrl: toAbsoluteImageUrl(character.photoUrl),
    }));
  },

  async getCharacterById(characterId: string) {
    const [character] = await db
      .select()
      .from(characters)
      .where(eq(characters.characterId, characterId));
    if (!character) return character;

    return {
      ...character,
      photoUrl: toAbsoluteImageUrl(character.photoUrl),
    };
  },

  async updateCharacterPhoto(
    characterId: string,
    photoUrl: string | null,
    photoGcsUri: string | null,
  ) {
    const [updated] = await db.transaction(async (tx) => {
      await assertReusableCharacterReadyForUpdate(tx, characterId);
      return tx
        .update(characters)
        .set({
          photoUrl: photoUrl ? toRelativeImagePath(photoUrl) : null,
          photoGcsUri: photoGcsUri,
        })
        .where(eq(characters.characterId, characterId))
        .returning();
    });

    if (!updated) return null;

    return {
      ...updated,
      photoUrl: toAbsoluteImageUrl(updated.photoUrl),
    };
  },
};

// Story-Character relationship operations
export const storyCharacterService = {
  async addCharacterToStory(
    storyId: string,
    characterId: string,
    role?:
      | 'protagonist'
      | 'antagonist'
      | 'supporting'
      | 'mentor'
      | 'comic_relief'
      | 'love_interest'
      | 'sidekick'
      | 'narrator'
      | 'other'
      | null,
  ) {
    return db.transaction(async (tx) => {
      await assertEditableStoryCharacters(tx, storyId);
      const [relation] = await tx
        .insert(storyCharacters)
        .values({ storyId, characterId, role })
        .onConflictDoNothing({ target: [storyCharacters.storyId, storyCharacters.characterId] })
        .returning();
      if (relation) return relation;
      const [existing] = await tx
        .select()
        .from(storyCharacters)
        .where(
          and(eq(storyCharacters.storyId, storyId), eq(storyCharacters.characterId, characterId)),
        );
      return existing;
    });
  },

  async getCharactersByStory(storyId: string) {
    const results = await db
      .select({
        character: characters,
        role: storyCharacters.role,
      })
      .from(storyCharacters)
      .innerJoin(characters, eq(storyCharacters.characterId, characters.characterId))
      .where(eq(storyCharacters.storyId, storyId));

    return results.map((result) => ({
      ...result,
      character: {
        ...result.character,
        photoUrl: toAbsoluteImageUrl(result.character.photoUrl),
      },
    }));
  },

  async getStoriesByCharacter(characterId: string) {
    const results = await db
      .select({
        story: stories,
        role: storyCharacters.role,
      })
      .from(storyCharacters)
      .innerJoin(stories, eq(storyCharacters.storyId, stories.storyId))
      .where(eq(storyCharacters.characterId, characterId));

    return results.map((result) => ({
      ...result,
      story: {
        ...result.story,
        featureImageUri: toAbsoluteImageUrl(result.story.featureImageUri),
      },
    }));
  },
  async removeCharacterFromStory(storyId: string, characterId: string) {
    await db.transaction(async (tx) => {
      await assertEditableStoryCharacters(tx, storyId);
      await tx
        .delete(storyCharacters)
        .where(
          and(eq(storyCharacters.storyId, storyId), eq(storyCharacters.characterId, characterId)),
        );
    });
  },
};

// Credit operations
export const creditService = {
  async addCreditEntry(
    authorId: string,
    amount: number,
    creditEventType:
      | 'initialCredit'
      | 'creditPurchase'
      | 'eBookGeneration'
      | 'audioBookGeneration'
      | 'printOrder'
      | 'selfPrinting'
      | 'refund'
      | 'voucher'
      | 'promotion'
      | 'textEdit'
      | 'imageEdit',
    storyId?: string,
    purchaseId?: string,
  ) {
    // Insert the credit ledger entry
    const [entry] = await db
      .insert(creditLedger)
      .values({
        authorId,
        amount,
        creditEventType,
        storyId,
        purchaseId,
      })
      .returning();

    // Update or insert the author's credit balance
    await db
      .insert(authorCreditBalances)
      .values({
        authorId,
        totalCredits: amount,
        lastUpdated: new Date(),
      })
      .onConflictDoUpdate({
        target: authorCreditBalances.authorId,
        set: {
          totalCredits: sql`${authorCreditBalances.totalCredits} + ${amount}`,
          lastUpdated: new Date(),
        },
      });

    return entry;
  },

  async getAuthorCreditBalance(authorId: string) {
    const [balance] = await db
      .select()
      .from(authorCreditBalances)
      .where(eq(authorCreditBalances.authorId, authorId));

    return balance?.totalCredits ?? 0;
  },

  async getCreditHistory(authorId: string, limit: number = 50) {
    return await db
      .select({
        id: creditLedger.id,
        amount: creditLedger.amount,
        creditEventType: creditLedger.creditEventType,
        createdAt: creditLedger.createdAt,
        storyId: creditLedger.storyId,
        purchaseId: creditLedger.purchaseId,
      })
      .from(creditLedger)
      .where(eq(creditLedger.authorId, authorId))
      .orderBy(desc(creditLedger.createdAt))
      .limit(limit);
  },
  async initializeAuthorCredits(authorId: string, initialAmount: number = 0) {
    // Add initial credit entry
    await this.addCreditEntry(authorId, initialAmount, 'initialCredit');
    return initialAmount;
  },

  async canAfford(authorId: string, amount: number) {
    const balance = await this.getAuthorCreditBalance(authorId);
    return balance >= amount;
  },
  async deductCredits(
    authorId: string,
    amount: number,
    eventType:
      | 'eBookGeneration'
      | 'audioBookGeneration'
      | 'printOrder'
      | 'selfPrinting'
      | 'textEdit'
      | 'imageEdit',
    storyId?: string,
  ) {
    const canAfford = await this.canAfford(authorId, amount);
    if (!canAfford) {
      throw new Error('Insufficient credits');
    }

    return await this.addCreditEntry(authorId, -amount, eventType, storyId);
  },
  async addCredits(
    authorId: string,
    amount: number,
    eventType: 'creditPurchase' | 'refund' | 'voucher' | 'promotion',
    purchaseId?: string,
  ) {
    return await this.addCreditEntry(authorId, amount, eventType, undefined, purchaseId);
  },
};

// -----------------------------------------------------------------------------
// Promotion Code (Voucher) Service - Simple implementation
// -----------------------------------------------------------------------------
export const promotionCodeService = {
  async redeem(authorId: string, rawCode: string) {
    const code = rawCode.trim().toUpperCase();
    if (process.env.DIRECT_PAYMENTS_ENABLED === 'true') {
      const { lockDirectAuthor, applyWalletEntry } =
        await import('@/lib/direct-payments/entitlements');
      return db.transaction(async (tx) => {
        const invalid = { ok: false, error: 'invalid_code' } as const;
        const [promo] = await tx
          .select()
          .from(promotionCodes)
          .where(eq(promotionCodes.code, code))
          .for('update');
        const now = new Date();
        if (
          !promo?.active ||
          promo.creditAmount <= 0 ||
          (promo.validFrom && promo.validFrom > now) ||
          (promo.validUntil && promo.validUntil < now)
        )
          return invalid;
        const [used] = await tx
          .select({
            global: count(),
            personal: sql<number>`count(*) filter(where ${promotionCodeRedemptions.authorId}=${authorId})::int`,
          })
          .from(promotionCodeRedemptions)
          .where(eq(promotionCodeRedemptions.promotionCodeId, promo.promotionCodeId));
        if (
          (promo.maxGlobalRedemptions && used.global >= promo.maxGlobalRedemptions) ||
          (promo.maxRedemptionsPerUser && used.personal >= promo.maxRedemptionsPerUser)
        )
          return invalid;
        const wallet = await lockDirectAuthor(tx, authorId);
        const [redemption] = await tx
          .insert(promotionCodeRedemptions)
          .values({
            authorId,
            promotionCodeId: promo.promotionCodeId,
            creditsGranted: promo.creditAmount,
          })
          .returning();
        const redemptionId = redemption.promotionCodeRedemptionId;
        const amountCents = promo.creditAmount * 100;
        await applyWalletEntry(tx, {
          authorId,
          amountCents,
          kind: 'grant',
          idempotencyKey: 'voucher:' + redemptionId,
        });
        return {
          ok: true as const,
          code,
          redemptionId,
          amountCents,
          balanceCents: wallet.balanceCents + amountCents,
        };
      });
    }
    if (!code) {
      return { ok: false, error: 'invalid_code' as const };
    }

    // UX Simplification (Phase 1): All failure reasons intentionally mapped to 'invalid_code'.
    // This keeps user messaging consistent and avoids leaking internal state such as
    // per-user/global limits or activation windows. Internally we could later add
    // logging/metrics with distinct reasons without changing the external contract.
    // Future (Referral Phase): If promo.type === 'REFERRAL', we would also credit the
    // referrerAuthorId here (when defined) and potentially use a different creditEventType.

    // Fetch code
    const [promo] = await db.select().from(promotionCodes).where(eq(promotionCodes.code, code));
    if (!promo || !promo.active) {
      return { ok: false, error: 'invalid_code' as const }; // unified generic per requirement 4
    }
    const now = new Date();
    if (promo.validFrom && now < promo.validFrom) {
      return { ok: false, error: 'invalid_code' as const };
    }
    if (promo.validUntil && now > promo.validUntil) {
      return { ok: false, error: 'invalid_code' as const };
    }

    // Count existing redemptions (simple approach)
    // Previous implementation used db.execute() and assumed the return value was a plain array.
    // Depending on the driver (pg vs postgres-js) db.execute can return an object with a rows property,
    // which caused a runtime TypeError when destructuring. Use Drizzle's query builder + count() instead
    // which reliably returns an array with a single row containing the aggregate value.
    const userCountResult = await db
      .select({ count: count() })
      .from(promotionCodeRedemptions)
      .where(
        and(
          eq(promotionCodeRedemptions.promotionCodeId, promo.promotionCodeId),
          eq(promotionCodeRedemptions.authorId, authorId),
        ),
      );
    const userCount = userCountResult[0]?.count ?? 0;
    if (promo.maxRedemptionsPerUser && userCount >= promo.maxRedemptionsPerUser) {
      return { ok: false, error: 'invalid_code' as const };
    }
    if (promo.maxGlobalRedemptions) {
      const globalCountResult = await db
        .select({ count: count() })
        .from(promotionCodeRedemptions)
        .where(eq(promotionCodeRedemptions.promotionCodeId, promo.promotionCodeId));
      const globalCount = globalCountResult[0]?.count ?? 0;
      if (globalCount >= promo.maxGlobalRedemptions) {
        return { ok: false, error: 'invalid_code' as const };
      }
    }

    if (promo.creditAmount <= 0) {
      return { ok: false, error: 'invalid_code' as const };
    }

    // Grant credits (recorded as 'voucher'). For referral/other types we may branch here later.
    const ledger = await creditService.addCredits(authorId, promo.creditAmount, 'voucher');

    // Record redemption
    const [redemption] = await db
      .insert(promotionCodeRedemptions)
      .values({
        promotionCodeId: promo.promotionCodeId,
        authorId,
        creditsGranted: promo.creditAmount,
        creditLedgerEntryId: ledger.id,
      })
      .returning({ redemptionId: promotionCodeRedemptions.promotionCodeRedemptionId });

    const balance = await creditService.getAuthorCreditBalance(authorId);
    return {
      ok: true as const,
      code,
      creditsGranted: promo.creditAmount,
      balance,
      redemptionId: redemption?.redemptionId,
    };
  },
};

// AI Edit operations
export const aiEditService = {
  async getEditCount(
    authorId: string,
    action: 'textEdit' | 'imageEdit',
    reader: Pick<typeof db, 'select'> = db,
  ): Promise<number> {
    const result = await reader
      .select({ count: count() })
      .from(aiEdits)
      .where(and(eq(aiEdits.authorId, authorId), eq(aiEdits.action, action)));

    return result[0]?.count || 0;
  },

  async calculateRequiredCredits(
    authorId: string,
    action: 'textEdit' | 'imageEdit',
    reader: Pick<typeof db, 'select'> = db,
  ): Promise<number> {
    const editCount = await this.getEditCount(authorId, action, reader);

    if (action === 'textEdit') {
      // First 5 edits are free, then charge every 5th edit (6th, 11th, 16th, etc.)
      if (editCount < 5) {
        return 0; // Still in free tier
      }

      // Check if we need to charge for this edit (every 5th edit after the free ones)
      const paidEdits = editCount - 4; // editCount 5 becomes paidEdits 1, etc.
      if (paidEdits % 5 === 0) {
        // Get pricing from database with fallback
        try {
          const pricing = await pricingService.getPricingByServiceCode('AiTextEditing', reader);
          return pricing?.credits || 1; // Fallback to 1 credit
        } catch (error) {
          console.error('Error fetching AiTextEditing pricing:', error);
          return 1; // Fallback to 1 credit
        }
      }
      return 0;
    } else if (action === 'imageEdit') {
      // First image edit is free, then charge for every edit after
      if (editCount === 0) {
        return 0; // First edit is free
      }
      // Get pricing from database with fallback
      try {
        const pricing = await pricingService.getPricingByServiceCode('AiImageEditing', reader);
        return pricing?.credits || 1; // Fallback to 1 credit
      } catch (error) {
        console.error('Error fetching AiImageEditing pricing:', error);
        return 1; // Fallback to 1 credit
      }
    }

    return 0;
  },

  async calculateMultipleEditCredits(
    authorId: string,
    action: 'textEdit' | 'imageEdit',
    editCount: number,
  ): Promise<{
    totalCredits: number;
    freeEdits: number;
    paidEdits: number;
    breakdown: Array<{ editNumber: number; credits: number; isFree: boolean }>;
  }> {
    const currentEditCount = await this.getEditCount(authorId, action);
    const breakdown: Array<{ editNumber: number; credits: number; isFree: boolean }> = [];
    let totalCredits = 0;
    let freeEdits = 0;
    let paidEdits = 0;

    for (let i = 0; i < editCount; i++) {
      const editNumber = currentEditCount + i + 1;
      let credits = 0;
      let isFree = true;

      if (action === 'textEdit') {
        if (editNumber <= 5) {
          credits = 0;
          isFree = true;
        } else {
          const paidEditNumber = editNumber - 5;
          if (paidEditNumber % 5 === 0) {
            try {
              const pricing = await pricingService.getPricingByServiceCode('AiTextEditing');
              credits = pricing?.credits || 1;
              isFree = false;
            } catch (error) {
              console.error('Error fetching AiTextEditing pricing:', error);
              credits = 1;
              isFree = false;
            }
          }
        }
      } else if (action === 'imageEdit') {
        if (editNumber === 1) {
          credits = 0;
          isFree = true;
        } else {
          try {
            const pricing = await pricingService.getPricingByServiceCode('AiImageEditing');
            credits = pricing?.credits || 1;
            isFree = false;
          } catch (error) {
            console.error('Error fetching AiImageEditing pricing:', error);
            credits = 1;
            isFree = false;
          }
        }
      }

      breakdown.push({ editNumber, credits, isFree });
      totalCredits += credits;

      if (isFree) {
        freeEdits++;
      } else {
        paidEdits++;
      }
    }

    return {
      totalCredits,
      freeEdits,
      paidEdits,
      breakdown,
    };
  },

  async checkEditPermission(
    authorId: string,
    action: 'textEdit' | 'imageEdit',
  ): Promise<{
    canEdit: boolean;
    requiredCredits: number;
    currentBalance: number;
    editCount: number;
    message?: string;
    nextThreshold?: number;
    isFree?: boolean;
  }> {
    const requiredCredits = await this.calculateRequiredCredits(authorId, action);
    const currentBalance = await creditService.getAuthorCreditBalance(authorId);
    const editCount = await this.getEditCount(authorId, action);

    const canEdit = requiredCredits === 0 || currentBalance >= requiredCredits;

    let message;
    let nextThreshold;
    const isFree = requiredCredits === 0;

    if (action === 'textEdit') {
      if (editCount < 5) {
        const remaining = 5 - editCount;
        message = `${remaining} free edits remaining`;
        nextThreshold = 5;
      } else {
        const nextChargeAt = Math.ceil((editCount - 4) / 5) * 5 + 5;
        const editsUntilCharge = nextChargeAt - editCount;
        if (editsUntilCharge > 1) {
          message = `${editsUntilCharge - 1} free edits remaining`;
        } else if (requiredCredits > 0) {
          message = `Next edit will cost ${requiredCredits} credit(s)`;
        }
        nextThreshold = nextChargeAt;
      }
    } else if (action === 'imageEdit') {
      if (editCount === 0) {
        message = `1 free edit remaining`;
        nextThreshold = 1;
      } else if (requiredCredits > 0) {
        message = `Next edit will cost ${requiredCredits} credit(s)`;
      }
    }

    if (!canEdit && requiredCredits > 0) {
      message = `Insufficient credits. You need ${requiredCredits} credit(s) but have ${currentBalance}.`;
    }

    return {
      canEdit,
      requiredCredits,
      currentBalance,
      editCount,
      message,
      nextThreshold,
      isFree,
    };
  },

  async recordSuccessfulEdit(
    authorId: string,
    storyId: string,
    action: 'textEdit' | 'imageEdit',
    metadata?: Record<string, unknown>,
  ): Promise<void> {
    // Check if credits need to be deducted
    const requiredCredits = await this.calculateRequiredCredits(authorId, action);

    // Deduct credits if required
    if (requiredCredits > 0) {
      await creditService.deductCredits(authorId, requiredCredits, action, storyId);
    }

    // Record the edit action
    await db.insert(aiEdits).values({
      authorId,
      storyId,
      action,
      metadata,
    });
  },

  async getEditHistory(
    authorId: string,
    limit: number = 50,
  ): Promise<
    Array<{
      id: string;
      storyId: string;
      action: 'textEdit' | 'imageEdit';
      requestedAt: Date;
      metadata: unknown;
    }>
  > {
    return await db
      .select({
        id: aiEdits.id,
        storyId: aiEdits.storyId,
        action: aiEdits.action,
        requestedAt: aiEdits.requestedAt,
        metadata: aiEdits.metadata,
      })
      .from(aiEdits)
      .where(eq(aiEdits.authorId, authorId))
      .orderBy(desc(aiEdits.requestedAt))
      .limit(limit);
  },
};

// Chapter operations
export const chapterService = {
  async createChapter(chapterData: {
    storyId: string;
    authorId: string;
    title: string;
    htmlContent: string;
    chapterNumber: number;
    version?: number;
    imageUri?: string;
    imageThumbnailUri?: string;
    audioUri?: string;
  }) {
    const [chapter] = await db
      .insert(chapters)
      .values({
        storyId: chapterData.storyId,
        authorId: chapterData.authorId,
        title: chapterData.title,
        htmlContent: chapterData.htmlContent,
        chapterNumber: chapterData.chapterNumber,
        version: chapterData.version || 1,
        imageUri: toRelativeImagePath(chapterData.imageUri),
        imageThumbnailUri: toRelativeImagePath(chapterData.imageThumbnailUri),
        audioUri: chapterData.audioUri,
      })
      .returning();

    // Convert relative paths back to absolute URLs for response
    return {
      ...chapter,
      imageUri: toAbsoluteImageUrl(chapter.imageUri),
      imageThumbnailUri: toAbsoluteImageUrl(chapter.imageThumbnailUri),
    };
  },

  async getChapterById(chapterId: string) {
    const [chapter] = await db.select().from(chapters).where(eq(chapters.id, chapterId));
    if (!chapter) return chapter;

    return {
      ...chapter,
      imageUri: toAbsoluteImageUrl(chapter.imageUri),
      imageThumbnailUri: toAbsoluteImageUrl(chapter.imageThumbnailUri),
    };
  },

  async getChaptersByStory(storyId: string) {
    const chapterResults = await db
      .select()
      .from(chapters)
      .where(eq(chapters.storyId, storyId))
      .orderBy(asc(chapters.chapterNumber));

    return chapterResults.map((chapter) => ({
      ...chapter,
      imageUri: toAbsoluteImageUrl(chapter.imageUri),
      imageThumbnailUri: toAbsoluteImageUrl(chapter.imageThumbnailUri),
    }));
  },

  async updateChapter(chapterId: string, updates: Partial<typeof chapters.$inferInsert>) {
    // Convert any image URLs to relative paths for storage
    const processedUpdates = {
      ...updates,
      ...(updates.imageUri !== undefined && { imageUri: toRelativeImagePath(updates.imageUri) }),
      ...(updates.imageThumbnailUri !== undefined && {
        imageThumbnailUri: toRelativeImagePath(updates.imageThumbnailUri),
      }),
    };

    const [chapter] = await db
      .update(chapters)
      .set(processedUpdates)
      .where(eq(chapters.id, chapterId))
      .returning();

    return {
      ...chapter,
      imageUri: toAbsoluteImageUrl(chapter.imageUri),
      imageThumbnailUri: toAbsoluteImageUrl(chapter.imageThumbnailUri),
    };
  },

  async deleteChapter(chapterId: string) {
    await db.delete(chapters).where(eq(chapters.id, chapterId));
  },

  async getStoryChapters(storyId: string): Promise<
    Array<{
      id: string;
      chapterNumber: number;
      title: string;
      imageUri: string | null;
      imageThumbnailUri: string | null;
      htmlContent: string;
      audioUri: string | null;
      version: number;
      createdAt: Date;
      updatedAt: Date;
    }>
  > {
    // Get the latest version for each chapter
    const latestVersionsSubquery = db
      .select({
        storyId: chapters.storyId,
        chapterNumber: chapters.chapterNumber,
        latestVersion: max(chapters.version).as('latest_version'),
      })
      .from(chapters)
      .where(eq(chapters.storyId, storyId))
      .groupBy(chapters.storyId, chapters.chapterNumber)
      .as('latest_versions');

    const chapterResults = await db
      .select({
        id: chapters.id,
        chapterNumber: chapters.chapterNumber,
        title: chapters.title,
        imageUri: chapters.imageUri,
        imageThumbnailUri: chapters.imageThumbnailUri,
        htmlContent: chapters.htmlContent,
        audioUri: chapters.audioUri,
        version: chapters.version,
        createdAt: chapters.createdAt,
        updatedAt: chapters.updatedAt,
      })
      .from(chapters)
      .innerJoin(
        latestVersionsSubquery,
        and(
          eq(chapters.storyId, latestVersionsSubquery.storyId),
          eq(chapters.chapterNumber, latestVersionsSubquery.chapterNumber),
          eq(chapters.version, latestVersionsSubquery.latestVersion),
        ),
      )
      .where(eq(chapters.storyId, storyId))
      .orderBy(asc(chapters.chapterNumber));

    return chapterResults.map((chapter) => ({
      ...chapter,
      imageUri: toAbsoluteImageUrl(chapter.imageUri),
      imageThumbnailUri: toAbsoluteImageUrl(chapter.imageThumbnailUri),
    }));
  },

  async getStoryChapter(
    storyId: string,
    chapterNumber: number,
  ): Promise<{
    id: string;
    chapterNumber: number;
    title: string;
    imageUri: string | null;
    imageThumbnailUri: string | null;
    htmlContent: string;
    audioUri: string | null;
    version: number;
    createdAt: Date;
    updatedAt: Date;
  } | null> {
    // Get the latest version of the specific chapter
    const latestVersionResult = await db
      .select({ latestVersion: max(chapters.version) })
      .from(chapters)
      .where(and(eq(chapters.storyId, storyId), eq(chapters.chapterNumber, chapterNumber)));

    const latestVersion = latestVersionResult[0]?.latestVersion;
    if (!latestVersion) return null;

    const [chapter] = await db
      .select({
        id: chapters.id,
        chapterNumber: chapters.chapterNumber,
        title: chapters.title,
        imageUri: chapters.imageUri,
        imageThumbnailUri: chapters.imageThumbnailUri,
        htmlContent: chapters.htmlContent,
        audioUri: chapters.audioUri,
        version: chapters.version,
        createdAt: chapters.createdAt,
        updatedAt: chapters.updatedAt,
      })
      .from(chapters)
      .where(
        and(
          eq(chapters.storyId, storyId),
          eq(chapters.chapterNumber, chapterNumber),
          eq(chapters.version, latestVersion),
        ),
      );

    if (!chapter) return null;

    return {
      ...chapter,
      imageUri: toAbsoluteImageUrl(chapter.imageUri),
      imageThumbnailUri: toAbsoluteImageUrl(chapter.imageThumbnailUri),
    };
  },

  async getTotalChaptersCount(storyId: string): Promise<number> {
    const result = await db
      .select({ count: count() })
      .from(chapters)
      .where(eq(chapters.storyId, storyId));

    return result[0]?.count || 0;
  },

  async getChapterTableOfContents(storyId: string): Promise<
    Array<{
      chapterNumber: number;
      title: string;
    }>
  > {
    // Get the latest version for each chapter for table of contents
    const latestVersionsSubquery = db
      .select({
        storyId: chapters.storyId,
        chapterNumber: chapters.chapterNumber,
        latestVersion: max(chapters.version).as('latest_version'),
      })
      .from(chapters)
      .where(eq(chapters.storyId, storyId))
      .groupBy(chapters.storyId, chapters.chapterNumber)
      .as('latest_versions');

    return await db
      .select({
        chapterNumber: chapters.chapterNumber,
        title: chapters.title,
      })
      .from(chapters)
      .innerJoin(
        latestVersionsSubquery,
        and(
          eq(chapters.storyId, latestVersionsSubquery.storyId),
          eq(chapters.chapterNumber, latestVersionsSubquery.chapterNumber),
          eq(chapters.version, latestVersionsSubquery.latestVersion),
        ),
      )
      .where(eq(chapters.storyId, storyId))
      .orderBy(asc(chapters.chapterNumber));
  },

  async updateChapterContent(
    storyId: string,
    chapterNumber: number,
    htmlContent: string,
    writer: Pick<typeof db, 'select' | 'insert'> = db,
  ): Promise<void> {
    // Find the maximum version number for this chapter
    const maxVersionResult = await writer
      .select({
        maxVersion: max(chapters.version),
      })
      .from(chapters)
      .where(and(eq(chapters.storyId, storyId), eq(chapters.chapterNumber, chapterNumber)));

    const maxVersion = maxVersionResult[0]?.maxVersion || 0;
    if (maxVersion === 0) {
      throw new Error(`Chapter ${chapterNumber} not found for story ${storyId}`);
    }

    // Get the full chapter details for the latest version
    const [chapterToUpdate] = await writer
      .select()
      .from(chapters)
      .where(
        and(
          eq(chapters.storyId, storyId),
          eq(chapters.chapterNumber, chapterNumber),
          eq(chapters.version, maxVersion),
        ),
      );

    if (!chapterToUpdate) {
      throw new Error(`Chapter ${chapterNumber} not found for story ${storyId}`);
    }

    // Create a new version with updated content
    const newVersion = maxVersion + 1;
    await writer.insert(chapters).values({
      storyId: chapterToUpdate.storyId,
      authorId: chapterToUpdate.authorId,
      title: chapterToUpdate.title,
      htmlContent: htmlContent,
      chapterNumber: chapterToUpdate.chapterNumber,
      version: newVersion,
      imageUri: chapterToUpdate.imageUri,
      imageThumbnailUri: chapterToUpdate.imageThumbnailUri,
      audioUri: chapterToUpdate.audioUri,
    });
  },

  async updateChapterImage(
    storyId: string,
    chapterNumber: number,
    imageUri: string,
  ): Promise<void> {
    // Find the maximum version number for this chapter
    const maxVersionResult = await db
      .select({
        maxVersion: max(chapters.version),
      })
      .from(chapters)
      .where(and(eq(chapters.storyId, storyId), eq(chapters.chapterNumber, chapterNumber)));

    const maxVersion = maxVersionResult[0]?.maxVersion || 0;
    if (maxVersion === 0) {
      throw new Error(`Chapter ${chapterNumber} not found for story ${storyId}`);
    }

    // Get the full chapter details for the latest version
    const [chapterToUpdate] = await db
      .select()
      .from(chapters)
      .where(
        and(
          eq(chapters.storyId, storyId),
          eq(chapters.chapterNumber, chapterNumber),
          eq(chapters.version, maxVersion),
        ),
      );

    if (!chapterToUpdate) {
      throw new Error(`Chapter ${chapterNumber} not found for story ${storyId}`);
    }

    // Create a new version with updated image
    const newVersion = maxVersion + 1;
    await db.insert(chapters).values({
      storyId: chapterToUpdate.storyId,
      authorId: chapterToUpdate.authorId,
      title: chapterToUpdate.title,
      htmlContent: chapterToUpdate.htmlContent,
      chapterNumber: chapterToUpdate.chapterNumber,
      version: newVersion,
      imageUri: imageUri,
      imageThumbnailUri: chapterToUpdate.imageThumbnailUri,
      audioUri: chapterToUpdate.audioUri,
    });
  },
};

// Export pricing service
export { pricingService } from './services/pricing';
