'use client';

import type { ComponentProps } from 'react';
import { useRef } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { beginAuthEntry } from '@/lib/analytics/auth-entry-client';
import { AUTH_ENTRY_PARAM, SIGNUP_HANDOFF_PARAM, withAuthReference } from '@/lib/auth-return';
import { getStoredConsent } from '@/lib/consent';

type Props = Omit<ComponentProps<typeof Link>, 'href' | 'onNavigate'> & { href: string };

function AuthEntryLink({ href, action, ...props }: Props & { action: 'prepare' | 'signup' }) {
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
        void beginAuthEntry(action).then((reference) => {
          navigating.current = false;
          const parameter = action === 'signup' ? SIGNUP_HANDOFF_PARAM : AUTH_ENTRY_PARAM;
          router.push(withAuthReference(href, parameter, reference));
        });
      }}
    />
  );
}

export default function RegistrationLink(props: Props) {
  return <AuthEntryLink {...props} action="signup" />;
}

export function SignInLink(props: Props) {
  return <AuthEntryLink {...props} action="prepare" />;
}
