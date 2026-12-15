import type { Metadata } from 'next';
import { getTranslations, setRequestLocale } from 'next-intl/server';
import { notFound, permanentRedirect } from 'next/navigation';
import { ArrowLeft, Calendar, Clock } from 'lucide-react';
import Link from 'next/link';
import BlogImage from '@/components/BlogImage';
import { MDXRemote } from 'next-mdx-remote/rsc';
import remarkGfm from 'remark-gfm';
import rehypeSlug from 'rehype-slug';
import rehypeAutolinkHeadings from 'rehype-autolink-headings';
import { BlogLocale, BLOG_SUPPORTED_LOCALES, blogService } from '@/db/services/blog';
import { mdxComponents } from '@/lib/blog/mdx-components';
import { normalizeMdxIndentation } from '@/lib/blog/mdx-format';
import { calculateReadingTimeFromMdx } from '@/lib/blog/readingTime';
import { validateMdxSource } from '@/lib/blog/mdx-validate';
import { routing } from '@/i18n/routing';
import ShareButton from '@/components/ShareButton';
import BackToTopButton from '@/components/BackToTopButton';
import InlineMarkdown from '@/lib/blog/InlineMarkdown';
import { formatDate } from '@/utils/date';
import { buildLocalizedPath, buildLocalizedUrl } from '@/lib/seo';
import { resolveBlogPostRoute, type BlogRouteResolution } from '@/lib/blog-route';
import { getPortugueseBlogGuideLinks } from '@/lib/blog-guide-links';
import { getRenderableBlogImageUrl } from '@/lib/blog-image-url';
import { ElevenLabsAudioNative } from '@/components/ElevenLabsAudioNative';

interface BlogPostPageProps {
  params: Promise<{
    locale: string;
    slug: string;
  }>;
}

export async function generateMetadata({ params }: BlogPostPageProps): Promise<Metadata> {
  const { locale, slug } = await params;

  if (!BLOG_SUPPORTED_LOCALES.includes(locale as BlogLocale)) {
    return { title: 'Not Found', robots: 'noindex,nofollow' };
  }

  try {
    const resolution = await resolveBlogPostRoute(locale as BlogLocale, slug);
    if (resolution.type === 'notFound') {
      return { title: 'Not Found', robots: 'noindex,nofollow' };
    }

    if (resolution.type === 'redirect') {
      return {
        title: 'Redirecting\u2026',
        robots: 'noindex,nofollow',
        alternates: {
          canonical: buildLocalizedUrl(resolution.locale, `/blog/${resolution.slug}`),
        },
      };
    }

    const { post, translations } = resolution;
    const pageUrl = buildLocalizedUrl(locale, `/blog/${post.slug}`);
    const heroImageUrl = getRenderableBlogImageUrl(post.heroImageUrl);
    const hreflangLinks = translations.reduce<Record<string, string>>((acc, translation) => {
      acc[translation.locale] = buildLocalizedUrl(translation.locale, `/blog/${translation.slug}`);
      return acc;
    }, {});

    return {
      title: post.title,
      description: post.summary,
      robots: 'index,follow,max-snippet:-1,max-image-preview:large',
      alternates: {
        canonical: pageUrl,
        languages: hreflangLinks,
      },
      openGraph: {
        title: post.title,
        description: post.summary,
        type: 'article',
        publishedTime: post.publishedAt?.toISOString(),
        url: pageUrl,
        images: heroImageUrl ? [{ url: heroImageUrl }] : undefined,
      },
      twitter: {
        card: 'summary_large_image',
        title: post.title,
        description: post.summary,
        images: heroImageUrl ? [heroImageUrl] : undefined,
      },
    };
  } catch (error) {
    console.error('Failed to generate metadata for blog post:', error);
    throw error;
  }
}

export default async function BlogPostPage({ params }: BlogPostPageProps) {
  const { locale, slug } = await params;

  if (!routing.locales.includes(locale as (typeof routing.locales)[number])) {
    notFound();
  }

  setRequestLocale(locale);

  if (!BLOG_SUPPORTED_LOCALES.includes(locale as BlogLocale)) {
    notFound();
  }

  const tBlogPost = await getTranslations({ locale, namespace: 'BlogPost' });

  // Fetch data before rendering — errors bubble to the nearest error.tsx boundary
  let resolution: BlogRouteResolution;
  try {
    resolution = await resolveBlogPostRoute(locale as BlogLocale, slug);
  } catch (error) {
    console.error('Failed to load blog post:', error);
    throw error;
  }

  if (resolution.type === 'notFound') {
    notFound();
  }

  if (resolution.type === 'redirect') {
    permanentRedirect(buildLocalizedPath(resolution.locale, `/blog/${resolution.slug}`));
  }

  const { post } = resolution;
  const audioUserId = process.env.NEXT_PUBLIC_ELEVENLABS_AUDIO_NATIVE_PUBLIC_USER_ID?.trim();

  const validation = validateMdxSource(post.contentMdx);
  if (!validation.ok) {
    console.error('Invalid MDX content:', validation.reason);
    notFound();
  }

  let adjacentPosts = null;
  try {
    adjacentPosts = await blogService.getAdjacent(locale as BlogLocale, post.publishedAt!);
  } catch (error) {
    console.warn('Failed to load adjacent posts:', error);
  }

  const readingTime = calculateReadingTimeFromMdx(post.contentMdx);
  const pageUrl = buildLocalizedUrl(locale, `/blog/${post.slug}`);
  const heroImageUrl = getRenderableBlogImageUrl(post.heroImageUrl);
  const relatedGuides =
    locale === 'pt-PT' ? getPortugueseBlogGuideLinks(`${post.title} ${post.summary}`) : [];

  return (
    <div className="min-h-screen bg-base-100">
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{
          __html: JSON.stringify({
            '@context': 'https://schema.org',
            '@type': 'Article',
            headline: post.title,
            datePublished: post.publishedAt?.toISOString(),
            dateModified: new Date(
              Math.max(
                post.publishedAt?.getTime() ?? 0,
                post.postUpdatedAt.getTime(),
                post.translationUpdatedAt.getTime(),
              ),
            ).toISOString(),
            image: heroImageUrl ? [heroImageUrl] : undefined,
            inLanguage: locale,
            mainEntityOfPage: {
              '@type': 'WebPage',
              '@id': pageUrl,
            },
            description: post.summary,
          }),
        }}
      />
      <div className="bg-base-200 border-b border-base-300">
        <div className="max-w-4xl mx-auto px-4 py-4">
          <Link href={`/${locale}/blog`} className="btn btn-ghost btn-sm gap-2 hover:bg-base-300">
            <ArrowLeft className="w-4 h-4" />
            {tBlogPost('backToList')}
          </Link>
        </div>
      </div>

      <article className="max-w-4xl mx-auto px-4 py-8">
        <header className="mb-8">
          <div className="flex flex-wrap items-center justify-between gap-4 text-sm text-base-content/60 mb-6">
            <div className="flex flex-wrap items-center gap-4">
              <div className="flex items-center gap-2">
                <Calendar className="w-4 h-4" />
                <span>
                  {tBlogPost('publishedOn', {
                    date: formatDate(post.publishedAt!, {
                      locale,
                      year: 'numeric',
                      month: 'long',
                      day: 'numeric',
                    }),
                  })}
                </span>
              </div>
              <div className="flex items-center gap-2">
                <Clock className="w-4 h-4" />
                <span>
                  {readingTime} {tBlogPost('readingTime')}
                </span>
              </div>
            </div>

            <ShareButton
              title={post.title}
              summary={post.summary}
              url={pageUrl}
              shareText={tBlogPost('sharePost')}
            />
          </div>

          <h1 className="text-4xl md:text-5xl font-bold mb-6 leading-tight text-primary">
            {post.title}
          </h1>

          {heroImageUrl && (
            <div className="mb-8">
              <BlogImage
                src={heroImageUrl}
                alt={post.title}
                width={800}
                height={600}
                className="w-full h-80 md:h-[28rem] object-cover rounded-lg shadow-lg"
                priority
              />
            </div>
          )}

          <InlineMarkdown
            text={post.summary}
            className="text-xl text-base-content/80 leading-relaxed mb-8 italic border-l-4 border-primary pl-6"
          />
          {audioUserId && (
            <ElevenLabsAudioNative
              key={pageUrl}
              publicUserId={audioUserId}
              label={tBlogPost('listenHeading')}
              loading={tBlogPost('audioLoading')}
              unavailable={tBlogPost('audioUnavailable')}
            />
          )}
        </header>

        <div className="prose prose-lg max-w-none mb-12">
          <MDXRemote
            source={normalizeMdxIndentation(post.contentMdx)}
            components={mdxComponents}
            options={{
              mdxOptions: {
                remarkPlugins: [remarkGfm],
                rehypePlugins: [
                  rehypeSlug,
                  [
                    rehypeAutolinkHeadings,
                    {
                      behavior: 'wrap',
                      properties: {
                        className: ['no-underline', 'hover:no-underline', 'focus:no-underline'],
                      },
                    },
                  ],
                ],
              },
            }}
          />
        </div>

        {locale === 'pt-PT' ? (
          <aside className="mb-12 rounded-2xl border border-primary/10 bg-base-200 p-6">
            <h2 className="text-2xl font-bold text-primary">Guias Mythoria relacionados</h2>
            <p className="mt-2 text-base-content/75">
              Continue a explorar ideias e exemplos para criar um livro personalizado.
            </p>
            {relatedGuides.length ? (
              <ul className="mt-5 grid gap-4 md:grid-cols-2">
                {relatedGuides.map((guide) => (
                  <li key={guide.href} className="rounded-xl bg-base-100 p-4 shadow-sm">
                    <Link href={guide.href} className="font-semibold text-primary hover:underline">
                      {guide.title}
                    </Link>
                    <p className="mt-2 text-sm leading-relaxed text-base-content/70">
                      {guide.description}
                    </p>
                  </li>
                ))}
              </ul>
            ) : null}
            <Link
              href="/pt-PT/lp"
              className="mt-5 inline-flex font-semibold text-primary hover:underline"
            >
              Ver todos os guias para livros personalizados
            </Link>
          </aside>
        ) : null}
      </article>

      {adjacentPosts && (adjacentPosts.previous || adjacentPosts.next) && (
        <nav className="bg-base-200 border-t border-base-300">
          <div className="max-w-4xl mx-auto px-4 py-8">
            <div className="grid md:grid-cols-2 gap-6">
              <div className="space-y-2">
                {adjacentPosts.previous ? (
                  <Link
                    href={`/${locale}/blog/${adjacentPosts.previous.slug}`}
                    className="block group"
                  >
                    <div className="text-sm text-base-content/60 mb-2">
                      &larr; {tBlogPost('previousPost')}
                    </div>
                    <div className="text-lg font-semibold group-hover:text-primary transition-colors">
                      {adjacentPosts.previous.title}
                    </div>
                  </Link>
                ) : (
                  <div></div>
                )}
              </div>

              <div className="space-y-2 md:text-right">
                {adjacentPosts.next ? (
                  <Link href={`/${locale}/blog/${adjacentPosts.next.slug}`} className="block group">
                    <div className="text-sm text-base-content/60 mb-2">
                      {tBlogPost('nextPost')} &rarr;
                    </div>
                    <div className="text-lg font-semibold group-hover:text-primary transition-colors">
                      {adjacentPosts.next.title}
                    </div>
                  </Link>
                ) : (
                  <div></div>
                )}
              </div>
            </div>
          </div>
        </nav>
      )}

      <BackToTopButton />
    </div>
  );
}
