export async function POST() {
  return Response.json(
    { error: 'legacy_endpoint_retired', balance: '/api/direct-payments/balance' },
    { status: 410 },
  );
}
