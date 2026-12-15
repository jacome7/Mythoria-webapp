import { GoogleAuth, IdTokenClient, Impersonated } from 'google-auth-library';
import { z } from 'zod';

const audience = 'https://mythoria.pt/api/internal/print';
const previewUrl = z
  .string()
  .url()
  .refine((value) => new URL(value).origin === 'https://storage.googleapis.com')
  .nullable();
const previewResponse = z.object({
  printRequestId: z.string(),
  ticketId: z.string(),
  proofVersion: z.number(),
  proof: z.object({ proofIdentity: z.string(), interiorUrl: previewUrl, coverUrl: previewUrl }),
});

type PreviewIdentity = {
  printRequestId: string;
  ticketId: string;
  proofVersion: number;
  proofIdentity: string;
};

export function matchingPreviews(expected: PreviewIdentity, data: unknown) {
  const view = previewResponse.parse(data);
  if (
    view.printRequestId !== expected.printRequestId ||
    view.ticketId !== expected.ticketId ||
    view.proofVersion !== expected.proofVersion ||
    view.proof.proofIdentity !== expected.proofIdentity
  ) {
    throw new Error('Current proof differs from remote preview');
  }
  return [view.proof.interiorUrl, view.proof.coverUrl] as const;
}

// Only the fixed read operation is available here. Never forward a local command.
export async function developmentPreviews(expected: PreviewIdentity) {
  const principal = process.env.PRINT_ADMIN_SERVICE_ACCOUNT;
  if (
    process.env.NODE_ENV !== 'development' ||
    !principal ||
    process.env.PRINT_DEV_REMOTE_PREVIEWS !== 'true'
  ) {
    throw new Error('Development previews are disabled');
  }
  const client = new IdTokenClient({
    targetAudience: audience,
    idTokenProvider: new Impersonated({
      sourceClient: await new GoogleAuth().getClient(),
      targetPrincipal: principal,
      targetScopes: [],
    }),
  });
  const { printRequestId, ticketId } = expected;
  const response = await client.request<{ data: unknown }>({
    url: audience + '/command',
    method: 'POST',
    data: { operation: 'get', input: { printRequestId, ticketId }, actor: { email: principal } },
    retry: false,
    timeout: 8000,
    redirect: 'error',
  });
  return matchingPreviews(expected, response.data.data);
}
