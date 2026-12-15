import { writeFile } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import { parseArgs } from 'node:util';
import { Pool, type PoolClient } from 'pg';
import { getPoolConfig } from '../src/lib/database-config';
import {
  editorialDigest,
  editorialEntries,
  editorialSections,
  faqEditorialCopy,
} from '../src/lib/faq-editorial';
import blogEditorial from './euro-blog-editorial.json';

type Snapshot = { id: string; updated_at: string };
type Section = Snapshot & {
  section_key: string;
  default_label: string;
  description: string | null;
  is_active: boolean;
};
type Faq = Snapshot & {
  section_id: string;
  faq_key: string;
  locale: string;
  is_published: boolean;
  title: string;
  content_mdx: string;
};
type Blog = Snapshot & {
  post_id: string;
  locale: string;
  title: string;
  summary: string;
  content_mdx: string;
};
type Change<Row, Update> = { key: string; before: Row; after: Update };

async function one<Row>(db: PoolClient, query: string, values: string[], key: string) {
  const { rows } = await db.query<{ snapshot: Row }>(query, values);
  if (rows.length !== 1) throw new Error(`Expected one record for ${key}; found ${rows.length}`);
  return rows[0].snapshot;
}

async function prepare(db: PoolClient, apply: boolean) {
  const lock = apply ? ' FOR UPDATE' : '';
  const sections: Section[] = [];
  const sectionChanges: Change<Section, { defaultLabel: string; description: string }>[] = [];
  const faqs: Change<Faq, ReturnType<typeof faqEditorialCopy>>[] = [];
  const blogs: Change<Blog, { summary: string; contentMdx: string }>[] = [];

  for (const sectionKey of new Set([
    ...Object.keys(editorialSections),
    ...Object.keys(editorialEntries),
  ])) {
    const section = await one<Section>(
      db,
      'SELECT to_jsonb(s) AS snapshot FROM faq_sections s WHERE section_key = $1' + lock,
      [sectionKey],
      sectionKey,
    );
    if (!section.is_active) throw new Error(`FAQ section is inactive: ${sectionKey}`);
    sections.push(section);
    const sectionCopy = editorialSections[sectionKey];
    if (
      sectionCopy &&
      (section.default_label !== sectionCopy.defaultLabel ||
        section.description !== sectionCopy.description)
    ) {
      if (editorialDigest(section.default_label, section.description) !== sectionCopy.prior) {
        throw new Error(`Unexpected FAQ section content: ${sectionKey}`);
      }
      const { defaultLabel, description } = sectionCopy;
      sectionChanges.push({
        key: sectionKey,
        before: section,
        after: { defaultLabel, description },
      });
    }

    for (const [faqKey, copies] of Object.entries(editorialEntries[sectionKey] ?? {})) {
      for (const [locale, copy] of Object.entries(copies)) {
        const key = `${sectionKey}/${faqKey}/${locale}`;
        const row = await one<Faq>(
          db,
          `SELECT to_jsonb(e) AS snapshot FROM faq_entries e
           WHERE section_id = $1 AND faq_key = $2 AND locale = $3` + lock,
          [section.id, faqKey, locale],
          key,
        );
        if (!row.is_published) throw new Error(`FAQ translation is unpublished: ${key}`);
        const after = faqEditorialCopy(copy, locale);
        if (row.title === after.title && row.content_mdx === after.contentMdx) continue;
        if (editorialDigest(row.title, row.content_mdx) !== copy.prior) {
          throw new Error(`Unexpected FAQ translation content: ${key}`);
        }
        faqs.push({ key, before: row, after });
      }
    }
  }

  for (const [slug, translations] of Object.entries(blogEditorial)) {
    for (const [locale, copy] of Object.entries(translations)) {
      const key = `${slug}/${locale}`;
      const row = await one<Blog>(
        db,
        `SELECT to_jsonb(t) AS snapshot FROM blog_post_translations t
         JOIN blog_posts p ON p.id = t.post_id
         WHERE p.slug_base = $1 AND t.locale = $2 AND p.status = 'published'` + lock,
        [slug, locale],
        key,
      );
      const prior = editorialDigest(row.title, row.summary, row.content_mdx);
      if (prior === copy.after) continue;
      if (prior !== copy.before) throw new Error(`Unexpected blog translation content: ${key}`);
      const summary =
        'summary' in copy && typeof copy.summary === 'string' ? copy.summary : row.summary;
      const contentMdx = copy.replacements.reduce(
        (content, { find, replace }) => content.replace(find, () => replace),
        row.content_mdx,
      );
      if (editorialDigest(row.title, summary, contentMdx) !== copy.after) {
        throw new Error(`Unexpected blog replacement: ${key}`);
      }
      blogs.push({ key, before: row, after: { summary, contentMdx } });
    }
  }
  return { sections, sectionChanges, faqs, blogs };
}

async function update(db: PoolClient, query: string, values: (string | null)[], key: string) {
  const { rowCount } = await db.query(query, values);
  if (rowCount !== 1) throw new Error(`Update predicate changed: ${key}`);
}

async function main() {
  const { values } = parseArgs({
    options: {
      apply: { type: 'boolean' },
      digest: { type: 'string' },
      backup: { type: 'string' },
    },
  });
  const apply = values.apply === true;
  if (apply && (!values.digest || !values.backup || !isAbsolute(values.backup))) {
    throw new Error('--apply requires the reviewed --digest and a new absolute --backup path');
  }
  if (!apply && (values.digest || values.backup)) {
    throw new Error('--digest and --backup are only used with --apply');
  }

  const pool = new Pool({ ...getPoolConfig(), max: 1 });
  try {
    const db = await pool.connect();
    try {
      await db.query(
        'BEGIN ISOLATION LEVEL REPEATABLE READ ' + (apply ? 'READ WRITE' : 'READ ONLY'),
      );
      await db.query("SET LOCAL lock_timeout = '5s'");
      const plan = await prepare(db, apply);
      const digest = editorialDigest(plan);
      const { sections, sectionChanges, faqs, blogs } = plan;
      const counts = {
        sections: sectionChanges.length,
        faqTranslations: faqs.length,
        blogTranslations: blogs.length,
      };
      if (!apply) {
        console.log(JSON.stringify({ mode: 'dry-run', digest, ...counts }, null, 2));
        return;
      }
      if (values.digest !== digest)
        throw new Error('Review digest does not match the current plan');
      if (!counts.sections && !counts.faqTranslations && !counts.blogTranslations) {
        console.log('The reviewed editorial copy is already stored.');
        return;
      }

      await writeFile(
        values.backup!,
        JSON.stringify(
          { createdAt: new Date().toISOString(), digest, sections, sectionChanges, faqs, blogs },
          null,
          2,
        ),
        { flag: 'wx', mode: 0o600, flush: true },
      );
      for (const { key, before, after } of sectionChanges) {
        await update(
          db,
          `UPDATE faq_sections SET default_label = $1, description = $2, updated_at = now()
           WHERE id = $3 AND section_key = $4 AND is_active AND default_label = $5
           AND description IS NOT DISTINCT FROM $6`,
          [
            after.defaultLabel,
            after.description,
            before.id,
            key,
            before.default_label,
            before.description,
          ],
          key,
        );
      }
      for (const { key, before, after } of faqs) {
        await update(
          db,
          `UPDATE faq_entries SET title = $1, content_mdx = $2, updated_at = now()
           WHERE id = $3 AND section_id = $4 AND faq_key = $5 AND locale = $6 AND is_published
           AND title = $7 AND content_mdx = $8`,
          [
            after.title,
            after.contentMdx,
            before.id,
            before.section_id,
            before.faq_key,
            before.locale,
            before.title,
            before.content_mdx,
          ],
          key,
        );
      }
      for (const { key, before, after } of blogs) {
        await update(
          db,
          `UPDATE blog_post_translations SET summary = $1, content_mdx = $2, updated_at = now()
           WHERE id = $3 AND post_id = $4 AND locale = $5 AND title = $6
           AND summary = $7 AND content_mdx = $8`,
          [
            after.summary,
            after.contentMdx,
            before.id,
            before.post_id,
            before.locale,
            before.title,
            before.summary,
            before.content_mdx,
          ],
          key,
        );
      }
      await db.query('COMMIT');
      console.log(JSON.stringify({ mode: 'applied', digest, ...counts }, null, 2));
    } finally {
      await db.query('ROLLBACK');
      db.release();
    }
  } finally {
    await pool.end();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : 'Editorial update failed');
  process.exitCode = 1;
});
