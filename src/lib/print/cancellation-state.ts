import { z } from 'zod';

const cancellationSchema = z.object({
  at: z.iso.datetime(),
  actor: z.string(),
  reason: z.string(),
  creditsReturned: z.number().int().nonnegative(),
  walletCentsReturned: z.number().int().nonnegative(),
  notifyPurchaser: z.boolean(),
});

const cancellationOptionsSchema = z.object({
  cancellationRequestedAt: z.iso.datetime().optional(),
  cancellation: cancellationSchema.optional(),
});

export function readPrintCancellation(options: unknown) {
  return cancellationOptionsSchema.safeParse(options).data ?? {};
}

const preDispatchStatuses = ['pending', 'preparing', 'proof_ready', 'held', 'manual_review'];

export function canCancelBeforeDispatch(input: {
  requestStatus: string;
  fulfillmentStatus: string | null;
  vendor: unknown;
  luluExternalId: string | null;
}) {
  return (
    input.requestStatus === 'requested' &&
    preDispatchStatuses.includes(input.fulfillmentStatus ?? '') &&
    !input.vendor &&
    !input.luluExternalId
  );
}
