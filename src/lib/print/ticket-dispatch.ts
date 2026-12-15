import { createLogger, format, transports } from 'winston';
import { getEnvironmentConfig } from '@/config/environment';
import type { Order } from './fulfillment';

const logger = createLogger({
  defaultMeta: { service: 'mythoria-webapp', component: 'print-ticket' },
  format: format.combine(format.timestamp(), format.json()),
  transports: [new transports.Console()],
});

export async function notifyAdminPrintDispatched(order: Order) {
  const { ticketId } = order.fulfillment;
  if (!ticketId) return;
  const printRequestId = order.request.id;
  let status: number | undefined;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const { admin } = getEnvironmentConfig();
      const response = await fetch(new URL('/api/tickets/print-dispatched', admin.apiUrl), {
        method: 'POST',
        redirect: 'error',
        headers: { 'content-type': 'application/json', 'x-api-key': admin.apiKey },
        body: JSON.stringify({ ticketId, printRequestId }),
        signal: AbortSignal.timeout(1500),
      });
      void response.body?.cancel().catch(() => undefined);
      if (response.ok) return;
      status = response.status;
      if (status < 500 && status !== 408 && status !== 429) break;
    } catch {
      status = undefined;
    }
  }
  logger.warn('print_dispatch_ticket_update_failed', { printRequestId, ticketId, status });
}
