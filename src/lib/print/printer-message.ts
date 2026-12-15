import { createHash } from 'node:crypto';
import { z } from 'zod';
import { eq } from 'drizzle-orm';
import { db } from '@/db';
import { partners, printFulfillmentSettings } from '@/db/schema';
import { PrintError, shippingSchema, type PrintProof } from './contracts';
import { proofReviewIdentity } from './proof-review';
import { readSquareEdition } from './premium-edition';
import { printOrderNumber } from './order-number';
import type { Order } from './fulfillment';

const printer = z.object({ id: z.uuid(), name: z.string(), email: z.email() });
export function assignmentOf(order: Order) {
  return printer.safeParse(order.fulfillment.printerAssignment).data ?? null;
}
export function printTitle(order: Order) {
  return (
    z.object({ storyTitle: z.string() }).safeParse(order.fulfillment.emailVariables).data
      ?.storyTitle ??
    z.object({ title: z.string() }).safeParse(order.request.printingOptions).data?.title ??
    printOrderNumber(order.request.id)
  );
}
type Transaction = Parameters<Parameters<typeof db.transaction>[0]>[0];
export async function activePrinter(id: string, tx?: Transaction) {
  const query = (tx ?? db)
    .select({
      id: partners.id,
      name: partners.name,
      email: partners.email,
      status: partners.status,
      type: partners.type,
    })
    .from(partners)
    .where(eq(partners.id, id));
  const [partner] = await (tx ? query.for('share') : query);
  const result = printer.safeParse(partner);
  if (!partner || partner.status !== 'active' || partner.type !== 'printer' || !result.success)
    throw new PrintError(
      'printer_inactive',
      'Select an active printer with a valid email address.',
    );
  return result.data;
}
export async function lockAssignedPrinter(
  tx: Transaction,
  order: Order,
  id: string,
  email: string,
  automatic: boolean,
) {
  const selected = assignmentOf(order);
  const current = await activePrinter(id, tx);
  if (
    !selected ||
    selected.id !== id ||
    selected.email !== email ||
    current.email !== email ||
    selected.name !== current.name
  )
    throw new PrintError(
      'printer_changed',
      'The printer changed. Save it again and review the new preview.',
    );
  if (automatic) {
    const [settings] = await tx
      .select({ enabled: printFulfillmentSettings.automaticPartnerRelease })
      .from(printFulfillmentSettings)
      .where(eq(printFulfillmentSettings.id, 'global'))
      .for('share');
    if (!settings?.enabled)
      throw new PrintError('automatic_disabled', 'Automatic printer dispatch is paused.');
  }
}
export const printerDraft = z.object({
  proofVersion: z.number().int().positive(),
  subject: z
    .string()
    .trim()
    .min(1)
    .max(200)
    .regex(/^[^\r\n]+$/),
  bodyText: z.string().trim().max(5000),
});
export type PrinterDraft = z.infer<typeof printerDraft>;
export function printerMessage(
  order: Order,
  proof: PrintProof,
  draft: PrinterDraft,
  staff: boolean,
) {
  const row = order.fulfillment;
  const partner = assignmentOf(order);
  if (!partner || row.proofVersion !== draft.proofVersion)
    throw new PrintError('printer_changed', 'Select a printer and refresh this proof.');
  const shipping = shippingSchema.parse(row.shippingSnapshot);
  const format = readSquareEdition(order.request.printingOptions)
    ? 'Capa dura quadrada (216 × 216 mm)'
    : row.binding === 'hardcover'
      ? 'A5 · Capa dura'
      : 'A5 · Capa mole';
  const bodyText = [
    draft.bodyText,
    '',
    staff ? 'Prova de produção' : 'Encomenda ' + printOrderNumber(order.request.id),
    printTitle(order),
    'Exemplares: ' + row.copies + ' · ' + format,
    'Páginas: ' + proof.pageCount + ' · Versão da prova: ' + row.proofVersion,
    'Entrega normal',
    '',
    'Morada de entrega',
    shipping.name,
    shipping.street1,
    shipping.street2,
    [shipping.postcode, shipping.city, shipping.state_code].filter(Boolean).join(' '),
    shipping.country_code,
    shipping.phone_number,
    shipping.email,
    shipping.recipient_tax_id ? 'NIF do destinatário: ' + shipping.recipient_tax_id : undefined,
  ]
    .filter((x) => x !== undefined)
    .join('\n')
    .trim();
  const links = proof.interior.size + proof.cover.size > 17 * 1024 * 1024;
  const previewId = createHash('sha256')
    .update(
      JSON.stringify([
        partner,
        proofReviewIdentity(row, proof),
        draft.subject,
        bodyText,
        links,
        shipping,
        row.updatedAt,
      ]),
    )
    .digest('hex');
  return {
    toEmail: partner.email,
    subject: draft.subject,
    bodyText,
    previewId,
    files: ['cover.pdf', 'interior.pdf'],
    links,
  };
}
