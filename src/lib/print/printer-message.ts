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
type Printer = z.infer<typeof printer>;
const deliveryMethod = z.enum(['pickup', 'ship']);
type DeliveryMethod = z.infer<typeof deliveryMethod>;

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
  bodyText: z.string().max(5000),
  deliveryMethod: deliveryMethod.optional(),
});
export type PrinterDraft = z.infer<typeof printerDraft>;

export function printerProofUsesLinks(proof: PrintProof) {
  return proof.interior.size + proof.cover.size > 17 * 1024 * 1024;
}

function printerShippingLines(shipping: z.infer<typeof shippingSchema>) {
  return [
    'Morada de entrega',
    shipping.name,
    shipping.street1,
    shipping.street2,
    [shipping.postcode, shipping.city, shipping.state_code].filter(Boolean).join(' '),
    shipping.country_code,
    shipping.phone_number,
    shipping.email,
    shipping.recipient_tax_id ? 'NIF do destinatário: ' + shipping.recipient_tax_id : undefined,
  ].filter((line) => line !== undefined);
}

export function printerEmailDefaults(
  order: Order,
  proof: PrintProof,
  partner: Printer,
  staff: boolean,
) {
  const row = order.fulfillment;
  const square = !!readSquareEdition(order.request.printingOptions);
  const binding = row.binding === 'hardcover' ? 'capa dura' : 'capa mole';
  const format = square ? 'quadrado (216 × 216 mm)' : 'A5 vertical';
  const production =
    square || row.binding === 'hardcover'
      ? 'com ' + binding
      : 'com o "vinca estética" para garantir que as páginas não se soltam';
  const fileLocation = printerProofUsesLinks(proof) ? 'através das ligações abaixo' : 'em anexo';
  const details = [
    staff ? 'Prova de produção' : 'Encomenda ' + printOrderNumber(order.request.id),
    printTitle(order),
    'Exemplares: ' + row.copies + ' · ' + binding,
    'Páginas: ' + proof.pageCount + ' · Versão da prova: ' + row.proofVersion,
  ].join('\n');
  const introduction = [
    'Boa tarde,',
    'Venho solicitar a impressão do livro que envio ' + fileLocation + '.',
    'Como habitual, solicito que o livro seja impresso, em formato ' +
      format +
      ', ' +
      production +
      '.',
  ];
  const closing = ['Em caso de qualquer dúvida, não hesitem em me contactar.', 'Obrigado,'];
  const pickup = [
    ...introduction,
    details,
    'Agradeço confirmação de quando a impressão estará disponível para levantamento.',
    ...closing,
  ].join('\n\n');
  const ship = [
    ...introduction,
    details,
    ['Entrega normal', ...printerShippingLines(shippingSchema.parse(row.shippingSnapshot))].join(
      '\n',
    ),
    'Agradeço confirmação de quando será possível expedir a encomenda.',
    ...closing,
  ].join('\n\n');
  const preferred: DeliveryMethod = /^south ?spirit$/i.test(
    partner.name.trim().replace(/\s+/g, ' '),
  )
    ? 'pickup'
    : 'ship';
  return { pickup, ship, deliveryMethod: preferred };
}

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
  const bodyText = draft.deliveryMethod
    ? draft.bodyText
    : [
        draft.bodyText.trim(),
        '',
        staff ? 'Prova de produção' : 'Encomenda ' + printOrderNumber(order.request.id),
        printTitle(order),
        'Exemplares: ' + row.copies + ' · ' + format,
        'Páginas: ' + proof.pageCount + ' · Versão da prova: ' + row.proofVersion,
        'Entrega normal',
        '',
        ...printerShippingLines(shipping),
      ]
        .join('\n')
        .trim();
  if (!bodyText.trim())
    throw new PrintError('printer_body_required', 'Enter a message for the printer.');
  const links = printerProofUsesLinks(proof);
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
        ...(draft.deliveryMethod ? [draft.deliveryMethod] : []),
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
