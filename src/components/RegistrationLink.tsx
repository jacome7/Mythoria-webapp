'use client';

import type { ComponentProps } from 'react';
import { useRef } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { beginAuthEntry } from '@/lib/analytics/auth-entry-client';
import { AUTH_ENTRY_PARAM, withAuthReference } from '@/lib/auth-return';
import { getStoredConsent } from '@/lib/consent';

type Props = Omit<ComponentProps<typeof Link>, 'href' | 'onNavigate'> & { href: string };

export default function RegistrationLink({ href, ...props }: Props) {
  const router = useRouter();
  const navigating = useRef(false);

  return (
    <Link
      {...props}
      href={href}
      onNavigate={(event) => {
        if (getStoredConsent()?.state.analytics_storage !== 'granted') return;
        event.preventDefault();
        if (navigating.current) return;
        navigating.current = true;
        void beginAuthEntry('prepare').then((reference) => {
          navigating.current = false;
          router.push(withAuthReference(href, AUTH_ENTRY_PARAM, reference));
        });
      }}
    />
  );
}

export { RegistrationLink as SignInLink };
