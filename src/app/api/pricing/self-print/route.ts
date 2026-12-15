import { publicEuroPrices } from '@/lib/direct-payments/public-pricing';
export async function GET() {
  return publicEuroPrices();
}
