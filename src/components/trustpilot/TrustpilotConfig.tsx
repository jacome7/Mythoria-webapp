'use client';
import { createContext, useContext, type ReactNode } from 'react';
import type { TrustpilotConfig } from '@/lib/trustpilot/config';

const Context = createContext<TrustpilotConfig>({
  homepage: false,
  collector: false,
  established: false,
  invitations: false,
});
export function TrustpilotProvider({
  config,
  children,
}: {
  config: TrustpilotConfig;
  children: ReactNode;
}) {
  return <Context.Provider value={config}>{children}</Context.Provider>;
}
export function useTrustpilot() {
  return useContext(Context);
}
