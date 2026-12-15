'use client';

import { useAuth } from '@clerk/nextjs';
import { ArrowRight, Book, BookOpen, Headphones, Printer, X } from 'lucide-react';
import Image from 'next/image';
import Link from 'next/link';
import { useLocale, useTranslations } from 'next-intl';
import { useCallback, useId, useRef, useState } from 'react';
import ModalPortal from '@/components/ModalPortal';
import RegistrationLink from '@/components/RegistrationLink';
import { buildHeroCtaHref } from '@/components/papercut/cta';
import styles from './ChristmasGiftBanner.module.css';

const giftOptions = {
  printed: Book,
  local: Printer,
  ebook: BookOpen,
  audio: Headphones,
};

const giftOptionOrder = {
  delivery: ['printed', 'local', 'ebook', 'audio'],
  lastMinute: ['local', 'ebook', 'audio', 'printed'],
} as const;

export default function ChristmasGiftBanner({ phase }: { phase: keyof typeof giftOptionOrder }) {
  const t = useTranslations('HomePage.christmasGifts');
  const locale = useLocale();
  const { isSignedIn } = useAuth();
  const [isOpen, setIsOpen] = useState(false);
  const exploreRef = useRef<HTMLButtonElement>(null);
  const bannerHeadingId = useId();
  const dialogHeadingId = useId();
  const lastMinute = phase === 'lastMinute';
  const guide =
    locale === 'pt-PT'
      ? '/pt-PT/lp/prendas-de-natal-para-criancas'
      : locale === 'es-ES'
        ? '/es-ES/lp/regalos-de-navidad-y-reyes-para-ninos'
        : null;

  const createHref = buildHeroCtaHref({ locale, intent: 'christmas', isSignedIn: !!isSignedIn });
  const CreateLink = isSignedIn ? Link : RegistrationLink;

  const openDialog = useCallback((dialog: HTMLDialogElement | null) => {
    if (!dialog) return;

    const trigger = exploreRef.current;
    const { body, documentElement } = document;
    const bodyOverflow = body.style.overflow;
    const rootOverflow = documentElement.style.overflow;

    dialog.showModal();
    body.style.overflow = 'hidden';
    documentElement.style.overflow = 'hidden';
    dialog.querySelector('button')?.focus();

    return () => {
      dialog.close();
      body.style.overflow = bodyOverflow;
      documentElement.style.overflow = rootOverflow;
      if (trigger?.isConnected) trigger.focus({ preventScroll: true });
    };
  }, []);

  return (
    <>
      <section
        aria-labelledby={bannerHeadingId}
        className={styles.banner}
        data-phase={phase}
        data-testid="christmas-gift-banner"
      >
        <Image
          className={styles.giftImage}
          src="/themes/christmas/icons/fa-gift-papercut.webp"
          alt=""
          width={88}
          height={88}
        />
        <div>
          <h2 id={bannerHeadingId} className={styles.bannerHeading}>
            {t(lastMinute ? 'lastMinuteTitle' : 'deliveryTitle')}
          </h2>
          <p className={styles.bannerBody}>
            {t(lastMinute ? 'lastMinuteBody' : 'deliveryBody')}{' '}
            {guide && (
              <Link className="font-semibold underline underline-offset-2" href={guide}>
                {t('giftGuide')}
              </Link>
            )}
          </p>
        </div>
        <button
          ref={exploreRef}
          type="button"
          className={styles.explore}
          aria-haspopup="dialog"
          data-testid="christmas-gift-explore"
          onClick={() => setIsOpen(true)}
        >
          {t('explore')}
          <ArrowRight aria-hidden="true" size={17} />
        </button>
      </section>

      {isOpen && (
        <ModalPortal>
          <dialog
            ref={openDialog}
            aria-modal="true"
            aria-labelledby={dialogHeadingId}
            className={styles.dialog}
            data-testid="christmas-gift-dialog"
            onCancel={(event) => {
              event.preventDefault();
              setIsOpen(false);
            }}
            onKeyDown={(event) => {
              if (event.key !== 'Tab') return;
              const focusable = event.currentTarget.querySelectorAll<HTMLElement>(
                'button:not([disabled]), a[href]',
              );
              const first = focusable[0];
              const last = focusable[focusable.length - 1];
              const active = document.activeElement;
              if (event.shiftKey && active === first) {
                event.preventDefault();
                last?.focus();
              } else if (!event.shiftKey && active === last) {
                event.preventDefault();
                first?.focus();
              }
            }}
            onClick={(event) => {
              if (event.target === event.currentTarget) setIsOpen(false);
            }}
          >
            <div className={styles.dialogPanel}>
              <header className={styles.dialogHeader}>
                <h2 id={dialogHeadingId} className={styles.dialogHeading}>
                  {t('heading')}
                </h2>
                <button
                  type="button"
                  className={styles.close}
                  aria-label={t('close')}
                  data-testid="christmas-gift-close"
                  onClick={() => setIsOpen(false)}
                >
                  <X aria-hidden="true" size={20} />
                </button>
              </header>

              <ul className={styles.options} role="list">
                {giftOptionOrder[phase].map((option) => {
                  const Icon = giftOptions[option];
                  const isLocal = option === 'local';
                  const OptionLink = isLocal ? Link : CreateLink;

                  return (
                    <li key={option} className={styles.option} data-gift-option={option}>
                      <div className={styles.optionHeading}>
                        <span className={styles.optionIcon}>
                          <Icon aria-hidden="true" size={20} strokeWidth={1.7} />
                        </span>
                        <h3>{t(`${option}.title`)}</h3>
                      </div>
                      <p>
                        {t(option === 'printed' && lastMinute ? 'printedAfter' : `${option}.body`)}
                      </p>
                      <OptionLink
                        href={isLocal ? `/${locale}/partners#printers` : createHref}
                        className={styles.optionLink}
                        prefetch={false}
                      >
                        {t(`${option}.cta`)}
                        <ArrowRight aria-hidden="true" size={16} />
                      </OptionLink>
                    </li>
                  );
                })}
              </ul>
            </div>
          </dialog>
        </ModalPortal>
      )}
    </>
  );
}
