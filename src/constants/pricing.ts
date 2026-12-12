export const SELF_PRINTING_SERVICE_CODE = 'selfPrinting' as const;
export const PRINTED_FASTER_DELIVERY_SERVICE_CODE = 'printedFasterDelivery' as const;

export function initialAuthorGrant(configured?: number) {
  return configured || 5;
}
