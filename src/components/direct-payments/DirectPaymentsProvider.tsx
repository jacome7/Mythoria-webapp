'use client';

import { createContext, useContext, type ReactNode } from 'react';

const DirectPaymentsContext = createContext(false);

export function DirectPaymentsProvider({
  enabled,
  children,
}: {
  enabled: boolean;
  children: ReactNode;
}) {
  return (
    <DirectPaymentsContext.Provider value={enabled}>{children}</DirectPaymentsContext.Provider>
  );
}

export function useDirectPayments() {
  return useContext(DirectPaymentsContext);
}
