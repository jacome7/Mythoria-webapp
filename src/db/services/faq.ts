import { presentFaqEntry, presentFaqSection } from '@/lib/faq-editorial';
import { matchesFaq } from '@/lib/faq-search';
import { db } from '../index';
import { faqSections, faqEntries } from '../schema';
import { eq, and, asc, sql, inArray } from 'drizzle-orm';
import { z } from 'zod';

const faqEntryId = z.guid();

export const faqService = {
  /**
   * Get all active FAQ sections with their published entries for a specific locale
   */
  async getFaqData(locale: string, sectionKey?: string, searchQuery?: string) {
    // Fetch active sections
    const whereConditions = [eq(faqSections.isActive, true)];

    if (sectionKey) {
      whereConditions.push(eq(faqSections.sectionKey, sectionKey));
    }

    const activeSections = await db
      .select()
      .from(faqSections)
      .where(and(...whereConditions))
      .orderBy(asc(faqSections.sortOrder));

    if (activeSections.length === 0) {
      return [];
    }

    const sectionIds = activeSections.map((section) => section.id);

    // Build WHERE clause for entries
    const entryConditions = [
      eq(faqEntries.locale, locale),
      eq(faqEntries.isPublished, true),
      inArray(faqEntries.sectionId, sectionIds),
    ];

    // Fetch published entries for these sections
    const entries = await db
      .select()
      .from(faqEntries)
      .where(and(...entryConditions))
      .orderBy(asc(faqEntries.sectionId), asc(faqEntries.questionSortOrder));

    return activeSections
      .map((section) => ({
        ...presentFaqSection(section),
        entries: entries
          .filter((entry) => entry.sectionId === section.id)
          .map((entry) => presentFaqEntry(entry, section.sectionKey))
          .filter((entry) => !searchQuery || matchesFaq(entry, searchQuery)),
      }))
      .filter((section) => section.entries.length > 0);
  },

  /**
   * Get a single FAQ entry by ID (for direct linking)
   */
  async getFaqEntryById(id: string, locale: string) {
    if (!faqEntryId.safeParse(id).success) return null;

    const [entry] = await db
      .select({
        entry: faqEntries,
        section: faqSections,
      })
      .from(faqEntries)
      .innerJoin(faqSections, eq(faqEntries.sectionId, faqSections.id))
      .where(
        and(
          eq(faqEntries.id, id),
          eq(faqEntries.locale, locale),
          eq(faqEntries.isPublished, true),
          eq(faqSections.isActive, true),
        ),
      );

    if (!entry) return null;
    return {
      ...presentFaqEntry(entry.entry, entry.section.sectionKey),
      section: presentFaqSection(entry.section),
    };
  },

  /** Search displayed FAQ questions and answers. */
  async searchFaqs(locale: string, searchQuery: string, sectionKey?: string) {
    if (!searchQuery.trim()) return [];
    const sections = await faqService.getFaqData(locale, sectionKey, searchQuery);
    return sections
      .flatMap(({ entries, ...section }) =>
        entries.map((entry) => ({ ...entry, section, relevanceScore: 1 })),
      )
      .slice(0, 50);
  },

  /**
   * Get FAQ statistics (for analytics/monitoring)
   */
  async getFaqStats(locale?: string) {
    const localeCondition = locale ? eq(faqEntries.locale, locale) : undefined;

    const [stats] = await db
      .select({
        totalSections: sql<number>`COUNT(DISTINCT ${faqSections.id})`,
        activeSections: sql<number>`SUM(CASE WHEN ${faqSections.isActive} = true THEN 1 ELSE 0 END)`,
        totalEntries: sql<number>`COUNT(${faqEntries.id})`,
        publishedEntries: sql<number>`SUM(CASE WHEN ${faqEntries.isPublished} = true THEN 1 ELSE 0 END)`,
      })
      .from(faqSections)
      .leftJoin(faqEntries, eq(faqSections.id, faqEntries.sectionId))
      .where(localeCondition);

    return stats;
  },
};
