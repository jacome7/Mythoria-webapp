'use client';

import { useUser } from '@clerk/nextjs';
import { createContext, useContext, useEffect, useReducer, useState, type ReactNode } from 'react';

const PrintOrderNavigationContext = createContext({
  hasPrintOrders: false,
  refreshPrintOrders: () => {},
});

export function usePrintOrderNavigation() {
  return useContext(PrintOrderNavigationContext);
}

export default function PrintOrderNavigationProvider({ children }: { children: ReactNode }) {
  const { isLoaded, isSignedIn, user } = useUser();
  const userId = isLoaded && isSignedIn ? user?.id : undefined;
  const [purchaserUserId, setPurchaserUserId] = useState<string>();
  const [refreshVersion, refreshPrintOrders] = useReducer((version: number) => version + 1, 0);

  useEffect(() => {
    if (!userId) return;
    const controller = new AbortController();
    fetch('/api/print-orders/availability', { cache: 'no-store', signal: controller.signal })
      .then(async (response) => (response.ok ? response.json() : null))
      .then((data) => {
        if (!controller.signal.aborted) {
          setPurchaserUserId(data?.hasPrintOrders === true ? userId : undefined);
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) setPurchaserUserId(undefined);
      });

    return () => controller.abort();
  }, [userId, refreshVersion]);

  return (
    <PrintOrderNavigationContext.Provider
      value={{ hasPrintOrders: Boolean(userId && purchaserUserId === userId), refreshPrintOrders }}
    >
      {children}
    </PrintOrderNavigationContext.Provider>
  );
}
