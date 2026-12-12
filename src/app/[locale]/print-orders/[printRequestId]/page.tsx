import { auth } from '@clerk/nextjs/server';
import type { Metadata } from 'next';
import { notFound, redirect } from 'next/navigation';
import { z } from 'zod';
import PurchaserPrintOrders from '@/components/print-order/PurchaserPrintOrders';
import { buildAuthEntryPath } from '@/lib/auth-return';
import { printOrderPath, printReviewPath, type PrintReviewLink } from '@/lib/print/order-links';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { robots: { index: false, follow: false } };

export default async function PrintOrderPage({
  params,
  searchParams,
}: {
  params: Promise<{ locale: string; printRequestId: string }>;
  searchParams: Promise<{
    proof?: string | string[];
    review?: string | string[];
    version?: string | string[];
  }>;
}) {
  const { locale, printRequestId } = await params;
  if (!z.uuid().safeParse(printRequestId).success) notFound();

  const query = await searchParams;
  const proofUnavailable = query.proof === 'unavailable';
  const version =
    typeof query.version === 'string' && /^[1-9]\d{0,9}$/.test(query.version)
      ? Number(query.version)
      : 0;
  const reviewLink: PrintReviewLink | undefined =
    version > 0 &&
    version <= 2_147_483_647 &&
    (query.review === 'approve' || query.review === 'report')
      ? { action: query.review, version }
      : undefined;
  const { userId } = await auth();
  if (!userId) {
    const returnPath = reviewLink
      ? printReviewPath(locale, printRequestId, reviewLink)
      : printOrderPath(locale, printRequestId, proofUnavailable);
    redirect(`${buildAuthEntryPath(locale, 'sign-in', returnPath)}&auth_mode=sign-in`);
  }

  return (
    <PurchaserPrintOrders
      orderId={printRequestId}
      proofUnavailable={proofUnavailable}
      {...(reviewLink ? { reviewLink } : {})}
    />
  );
}
