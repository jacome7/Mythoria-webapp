'use client';

import { useLocale, useTranslations } from 'next-intl';
import { usePathname, useRouter } from 'next/navigation';
import { SUPPORTED_LOCALES } from '@/config/locales';
import { useTransition } from 'react';
import { getLocaleSwitchPath } from '@/lib/language-switcher';

const LanguageSwitcher = () => {
  const locale = useLocale();
  const t = useTranslations('Header');
  const pathname = usePathname();
  const router = useRouter();
  const [, startTransition] = useTransition();
  const currentLanguage =
    new Intl.DisplayNames(locale, { type: 'language' }).of(locale.split('-')[0]) ?? locale;

  const handleLanguageChange = (newLocale: string) => {
    // Store the language preference in localStorage
    localStorage.setItem('mythoria-locale', newLocale);

    const safePathname =
      pathname || (typeof window !== 'undefined' ? window.location.pathname : '');
    const alternateHref =
      typeof document !== 'undefined'
        ? document.head
            .querySelector(`link[rel="alternate"][hreflang="${newLocale}"]`)
            ?.getAttribute('href')
        : null;
    const newPath = getLocaleSwitchPath(safePathname, newLocale, SUPPORTED_LOCALES, alternateHref);

    // Use Next.js router for navigation with full page reload for locale change
    startTransition(() => {
      router.push(newPath);
      router.refresh();
    });
  };

  const getLanguageLabel = (loc: string) => {
    switch (loc) {
      case 'en-US':
        return 'EN';
      case 'pt-PT':
        return 'PT';
      case 'es-ES':
        return 'ES';
      case 'fr-FR':
        return 'FR';
      case 'de-DE':
        return 'DE';
      default:
        return loc.toUpperCase();
    }
  };

  return (
    <div className="dropdown dropdown-end">
      <button
        type="button"
        className="btn btn-ghost btn-sm"
        aria-label={t('languageSelector', { language: currentLanguage })}
      >
        <svg
          xmlns="http://www.w3.org/2000/svg"
          className="h-4 w-4"
          fill="none"
          viewBox="0 0 24 24"
          stroke="currentColor"
          aria-hidden="true"
        >
          <path
            strokeLinecap="round"
            strokeLinejoin="round"
            strokeWidth="2"
            d="M21 12a9 9 0 01-9 9m9-9a9 9 0 00-9-9m9 9H3m9 9a9 9 0 01-9-9m9 9c1.657 0 3-4.03 3-9s-1.343-9-3-9m0 18c-1.657 0-3-4.03-3-9s1.343-9 3-9m-9 9a9 9 0 019-9"
          />
        </svg>
        {/* Always show the current locale label, including on mobile */}
        <span className="ml-1" aria-hidden="true">
          {getLanguageLabel(locale)}
        </span>
      </button>
      <ul
        tabIndex={0}
        className="dropdown-content z-[1] menu p-2 shadow bg-base-100 rounded-box w-32"
      >
        {SUPPORTED_LOCALES.map((availableLocale) => (
          <li key={availableLocale}>
            <button
              type="button"
              aria-current={locale === availableLocale || undefined}
              onClick={() => handleLanguageChange(availableLocale)}
              className={`flex items-center justify-between ${
                locale === availableLocale ? 'active' : ''
              }`}
            >
              <span lang={availableLocale}>
                {availableLocale === 'en-US'
                  ? 'English'
                  : availableLocale === 'pt-PT'
                    ? 'Português'
                    : availableLocale === 'es-ES'
                      ? 'Español'
                      : availableLocale === 'fr-FR'
                        ? 'Français'
                        : availableLocale === 'de-DE'
                          ? 'Deutsch'
                          : availableLocale}
              </span>
              <span className="text-xs opacity-60" aria-hidden="true">
                {getLanguageLabel(availableLocale)}
              </span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
};

export default LanguageSwitcher;
