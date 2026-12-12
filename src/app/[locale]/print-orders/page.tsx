import { auth } from '@clerk/nextjs/server';
import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import PurchaserPrintOrders from '@/components/print-order/PurchaserPrintOrders';
import { buildAuthEntryPath } from '@/lib/auth-return';
import { printOrdersPath } from '@/lib/print/order-links';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { robots: { index: false, follow: false } };

export default async function PrintOrdersPage({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  const { userId } = await auth();
  if (!userId) {
    redirect(`${buildAuthEntryPath(locale, 'sign-in', printOrdersPath(locale))}&auth_mode=sign-in`);
  }

  return <PurchaserPrintOrders />;
}
