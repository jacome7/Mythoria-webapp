import { getCurrentAuthor } from '@/lib/auth';
import { redirect } from 'next/navigation';
import EuroHistory from '@/components/EuroHistory';
export default async function PaymentHistory({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  const author = await getCurrentAuthor();
  if (!author) redirect('/' + locale + '/sign-in');
  return <EuroHistory locale={locale} authorId={author.authorId} />;
}
