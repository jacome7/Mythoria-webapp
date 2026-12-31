/** @jest-environment node */
import { randomInt, randomUUID } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import {
  getLuluCoverDimensions,
  quoteLuluOrderOptions,
  validateLuluFile,
  validateLuluFileDetailed,
} from '@/lib/lulu/client';
import { LULU_SKUS } from '@/lib/lulu/products';
import {
  addresses,
  partners,
  authors,
  directOrders,
  directWalletLedger,
  directWallets,
  printFulfillmentCosts,
  printFulfillments,
  printProviders,
  printRequests,
  stories,
} from '@/db/schema';

let mockDatabase: ReturnType<typeof drizzle>;
const mockSubmit = jest.fn();
const mockGetLuluJob = jest.fn();
const mockGetLuluJobCosts = jest.fn().mockResolvedValue(undefined);
const mockRenderOrderProof = jest.fn();
const mockLoadPublished = jest.fn();
const target = process.env.PRINT_TEST_DATABASE_URL;

jest.mock('@/db', () => ({
  get db() {
    return mockDatabase;
  },
}));
jest.mock('@/config/environment', () => ({
  getEnvironmentConfig: () => ({
    admin: { apiUrl: 'https://admin.test', apiKey: 'admin-key' },
    storyGeneration: { apiKey: 'sgw-key' },
    notification: { engineUrl: 'https://notifications.test', apiKey: 'notification-key' },
  }),
}));
jest.mock('./proof', () => ({
  assetFile: jest.fn(),
  verifyProofFile: jest.fn(),
  ensureProofFileAvailable: jest.fn(),
  renderOrderProof: (...args: unknown[]) => mockRenderOrderProof(...args),
  signedProofLink: jest.fn(async () => 'https://storage.test/signed'),
}));
jest.mock('@/lib/premium-children-book/storage', () => ({
  loadPublishedPremiumBook: (...args: unknown[]) => mockLoadPublished(...args),
}));
jest.mock('@/lib/lulu/client', () => ({
  luluConfigured: jest.requireActual('@/lib/lulu/client').luluConfigured,
  getLuluCoverDimensions: jest.fn(async () => ({ width: 1368, height: 738 })),
  validateLuluFile: jest.fn(async (kind, _options, saved, remember) => {
    if (saved) return saved;
    await remember(kind);
    return kind;
  }),
  validateLuluFileDetailed: jest.fn(async (kind, options, saved, remember) => {
    const addedBlankPages = kind === 'interior' && options.pageCount === 33 ? 1 : 0;
    if (!saved) await remember(kind);
    return {
      id: saved || kind,
      sourcePageCount: options.pageCount,
      normalizedPageCount: options.pageCount + addedBlankPages,
      addedBlankPages,
      warnings: [],
    };
  }),
  quoteLuluOrderOptions: jest.fn(async () => {
    const cheapest = { shippingLevel: 'EXPRESS', totalEur: 20 };
    return { cheapest, options: [cheapest] };
  }),
  getLuluJob: (...args: unknown[]) => mockGetLuluJob(...args),
  getLuluJobCosts: (...args: unknown[]) => mockGetLuluJobCosts(...args),
  submitLuluJob: (...args: unknown[]) => mockSubmit(...args),
}));

import { getPurchaserPrintOrder } from './purchaser-orders';
import { reserveDirectOrder } from '@/lib/direct-payments/orders';
import { proofReviewIdentity } from './proof-review';
import {
  verifyPrinter,
  assignPrinter,
  eligiblePartnerCount,
  previewPrinter,
  sendPrinter,
  releaseDuePartners,
} from './partner-dispatch';
import { getPublicPrintOptions, startPrintCheckout, setPrintSettings } from './checkout';
import { PREMIUM_SQUARE_PACKAGE } from './premium-edition';
import {
  correctSquareEdition,
  reviewLayout,
  hasPaidOrderForStory,
  pollLuluCosts,
  processPrintProof,
  recordPurchaserPrintProofDecision,
  reconcilePrintOrder,
  reserveManualPrint,
  selectPrintShipping,
  setPrintHold,
  submitPrintOrder,
  withPrintTicket,
} from './fulfillment';

(target ? describe : describe.skip)('paid print checkout in isolated PostgreSQL', () => {
  let pool: Pool;
  beforeAll(() => {
    const url = new URL(target!);
    if (
      !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) ||
      !/^\/print_test(?:_[a-z0-9_]+)?$/i.test(url.pathname) ||
      !url.port ||
      url.port === '5432'
    ) {
      throw new Error(
        'Use an isolated loopback database named print_test on an explicit non-default port.',
      );
    }
    pool = new Pool({ connectionString: url.toString(), max: 8 });
    mockDatabase = drizzle(pool);
  });
  afterAll(async () => {
    await pool?.end();
  });

  async function reservePrintPayment(
    author: { authorId: string; email: string },
    targetId: string,
    format: 'softcover' | 'square',
    copies: number,
  ) {
    const requestKey = randomUUID();
    const order = await reserveDirectOrder(
      author.authorId,
      {
        product: 'print',
        targetId,
        requestKey,
        useWallet: true,
        options: { format, copies, delivery: 'mail' },
      },
      { email: author.email, returnUrl: 'https://webapp.test/en-US/payment-return' },
    );
    expect(order.stripeCents).toBe(0);
    return { intentId: requestKey, directOrderId: order.id };
  }

  it('defaults Lulu settings to automatic while preserving an explicit pause', async () => {
    jest.replaceProperty(process, 'env', {
      ...process.env,
      LULU_PRINT_ENVIRONMENT: 'sandbox',
      LULU_PRINT_CLIENT_KEY: 'fixture',
      LULU_PRINT_CLIENT_SECRET: 'test-only',
      LULU_PRINT_CONTACT_EMAIL: 'test@example.test',
      LULU_PAPERBACK_POD_PACKAGE_ID: LULU_SKUS.paperback,
    });
    const manual = { defaultProvider: 'none', maxEurPerCopy: 20 } as const;
    const lulu = { ...manual, defaultProvider: 'lulu' } as const;
    const operator = 'fixture@example.test';
    try {
      await expect(setPrintSettings(manual, operator)).resolves.toMatchObject({
        automaticLuluRelease: false,
      });
      await expect(setPrintSettings(lulu, operator)).resolves.toMatchObject({
        automaticLuluRelease: true,
      });
      await expect(
        setPrintSettings({ ...lulu, automaticLuluRelease: false }, operator),
      ).resolves.toMatchObject({ automaticLuluRelease: false });
      await expect(
        setPrintSettings({ ...lulu, maxEurPerCopy: 25 }, operator),
      ).resolves.toMatchObject({ automaticLuluRelease: false, maxEurPerCopy: 25 });
    } finally {
      await setPrintSettings(manual, operator);
      jest.restoreAllMocks();
    }
  });

  it('creates a single paid ticket-backed order and submits the current proof only once during concurrent calls', async () => {
    jest.replaceProperty(process, 'env', {
      ...process.env,
      PRINT_PROOF_BUCKET: 'private-proof',
      PRINT_INTERNAL_AUDIENCE: 'https://webapp.test',
      PRINT_ADMIN_SERVICE_ACCOUNT: 'admin@example.test',
      PRINT_SCHEDULER_SERVICE_ACCOUNT: 'scheduler@example.test',
      DIRECT_PAYMENTS_ENABLED: 'true',
      LULU_PAPERBACK_POD_PACKAGE_ID: LULU_SKUS.paperback,
      LULU_PRINT_ENVIRONMENT: 'production',
    });
    try {
      const [author] = await mockDatabase
        .insert(authors)
        .values({
          clerkUserId: randomUUID(),
          email: randomUUID() + '@example.test',
          displayName: 'Integration Test',
        })
        .returning();
      const [story] = await mockDatabase
        .insert(stories)
        .values({
          title: 'Fixture',
          authorId: author.authorId,
          status: 'published',
          chapterCount: 4,
        })
        .returning();
      const [address] = await mockDatabase
        .insert(addresses)
        .values({
          authorId: author.authorId,
          type: 'delivery',
          line1: 'Example 1',
          city: 'Test',
          country: 'ZZ',
          postalCode: '00000',
          phone: '+351210000000',
        })
        .returning();
      await mockDatabase.insert(printProviders).values({
        name: 'Fixture',
        companyName: 'Fixture',
        emailAddress: 'print@example.test',
        phoneNumber: '1',
        address: 'Example 1',
        postalCode: '00000',
        city: 'Test',
        country: 'ZZ',
        prices: {},
        availableCountries: ['ZZ'],
      });
      await mockDatabase
        .insert(directWallets)
        .values({ authorId: author.authorId, balanceCents: 15000 });
      const form = {
        storyId: story.storyId,
        shippingId: address.addressId,
        ...(await reservePrintPayment(author, story.storyId, 'softcover', 1)),
        numberOfCopies: 1,
        printingOption: { serviceCode: 'printedSoftCover' as const },
      };
      const newForm = async () => ({
        ...form,
        ...(await reservePrintPayment(author, story.storyId, 'softcover', 1)),
      });
      const actor = 'operator@example.test';
      await setPrintSettings({ defaultProvider: 'none', maxEurPerCopy: 40 }, actor);

      const tickets = new Map<string, string>();
      const printerEmails: unknown[] = [];
      const dispatchUpdates: unknown[] = [];
      let rejectDispatchUpdate = false;
      let delivery = 'sent';
      let ticketActive = true;
      const proofEmails: unknown[] = [];
      jest.spyOn(global, 'fetch').mockImplementation(async (url, init) => {
        if (String(url) === 'https://notifications.test/email/print-order-proof') {
          proofEmails.push(JSON.parse(String(init?.body)));
          return proofEmails.length === 1
            ? new Response(null, { status: 202 })
            : Response.json({
                success: true,
                data: { deliveryStatus: 'sent', sentAt: new Date().toISOString() },
              });
        }
        if (String(url) === 'https://admin.test/api/tickets/print-dispatch-eligibility')
          return Response.json({ eligible: ticketActive });
        if (String(url) === 'https://admin.test/api/tickets/print-dispatched') {
          const { ticketId, printRequestId } = JSON.parse(String(init?.body));
          const order = await withPrintTicket(printRequestId, ticketId);
          dispatchUpdates.push({
            ticketId,
            printRequestId,
            method: init?.method,
            apiKey: new Headers(init?.headers).get('x-api-key'),
            status: order.fulfillment.status,
          });
          return new Response(null, {
            status: rejectDispatchUpdate ? 403 : dispatchUpdates.length === 1 ? 503 : 204,
          });
        }
        if (String(url).includes('admin-print-request/'))
          return Response.json({ deliveryStatus: delivery });
        if (String(url) === 'https://notifications.test/email/admin-print-request') {
          printerEmails.push(JSON.parse(String(init?.body)));
          return Response.json({ data: { deliveryStatus: delivery } });
        }
        const { orderDetails } = JSON.parse(String(init?.body)) as {
          orderDetails: { fulfillmentVersion: number; printRequestId: string };
        };
        expect(String(url)).toBe('https://admin.test/api/tickets/paid-print');
        expect(orderDetails.fulfillmentVersion).toBe(1);
        const ticket = tickets.get(orderDetails.printRequestId) ?? randomUUID();
        tickets.set(orderDetails.printRequestId, ticket);
        return Response.json({
          id: ticket,
          metadata: { printRequestId: orderDetails.printRequestId },
        });
      });
      const checkouts = await Promise.all([
        startPrintCheckout(form, author),
        startPrintCheckout(form, author),
        startPrintCheckout(form, author),
      ]);
      const { request, fulfillment } = checkouts[0];
      expect(new Set(checkouts.map(({ request }) => request.id))).toEqual(new Set([request.id]));
      expect(new Set(checkouts.map(({ fulfillment }) => fulfillment.ticketId))).toEqual(
        new Set([fulfillment.ticketId]),
      );
      expect(tickets.size).toBe(1);
      expect(checkouts.filter((entry) => !entry.duplicate)).toHaveLength(1);
      const [authorAfterCheckout] = await mockDatabase
        .select({ mobilePhone: authors.mobilePhone })
        .from(authors)
        .where(eq(authors.authorId, author.authorId));
      expect(authorAfterCheckout?.mobilePhone).toBe('+351210000000');
      const entries = await mockDatabase
        .select()
        .from(directWalletLedger)
        .where(
          and(
            eq(directWalletLedger.authorId, author.authorId),
            eq(directWalletLedger.kind, 'reserve'),
          ),
        );
      expect(entries.map(({ amountCents, orderId }) => ({ amountCents, orderId }))).toEqual([
        { amountCents: -2700, orderId: form.directOrderId },
      ]);
      const [paidOrder] = await mockDatabase
        .select()
        .from(directOrders)
        .where(eq(directOrders.id, form.directOrderId));
      expect(paidOrder).toMatchObject({ status: 'consumed', actionId: request.id, stripeCents: 0 });
      await expect(hasPaidOrderForStory(story.storyId)).resolves.toBe(true);
      await expect(hasPaidOrderForStory(story.storyId, new Date(0))).resolves.toBe(false);
      await expect(hasPaidOrderForStory(story.storyId, request.requestedAt)).resolves.toBe(true);
      await expect(hasPaidOrderForStory(randomUUID())).resolves.toBe(false);

      const asset = { bucket: 'b', object: 'o', generation: '1', size: 1, sha256: 'a'.repeat(64) };
      const manual = await startPrintCheckout(await newForm(), author);
      const cover = { ...asset, object: 'cover', generation: '2', sha256: 'b'.repeat(64) };
      mockRenderOrderProof.mockResolvedValue({
        interior: asset,
        cover,
        pageCount: 48,
        qaPassed: true,
        qaCriticalCount: 0,
        issues: ['image_below_300_ppi'],
      });
      mockRenderOrderProof.mockResolvedValueOnce({
        interior: asset,
        cover,
        pageCount: 34,
        qaPassed: false,
        qaCriticalCount: 0,
        issues: ['chapter_sparse_last_page'],
        findings: [
          {
            code: 'chapter_sparse_last_page',
            severity: 'warning',
            chapterNumber: 1,
            pageNumbers: [10],
            nonEmptyLineCount: 2,
          },
        ],
      });
      const blocked = await processPrintProof(manual.request.id);
      expect(blocked.fulfillment.status).toBe('manual_review');
      expect(proofEmails).toHaveLength(0);
      const expected = {
        proofVersion: 1,
        proofIdentity: proofReviewIdentity(blocked.fulfillment, { interior: asset, cover }),
      };
      const acceptances = await Promise.allSettled([
        reviewLayout(blocked, expected, actor, false),
        reviewLayout(blocked, expected, actor, false),
      ]);
      expect(acceptances.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
      const firstProofAttempt = await processPrintProof(manual.request.id);
      expect(firstProofAttempt.fulfillment).toMatchObject({
        status: 'pending',
        proofSentAt: null,
      });
      const sent = await processPrintProof(manual.request.id);
      expect(sent.fulfillment).toMatchObject({
        status: 'proof_ready',
        proofSentAt: expect.any(Date),
        proof: { issues: ['chapter_sparse_last_page'], qaPassed: false },
      });
      expect(mockRenderOrderProof).toHaveBeenCalledTimes(1);
      expect(proofEmails).toHaveLength(2);
      expect(proofEmails[1]).toEqual(proofEmails[0]);
      expect(proofEmails[1]).toMatchObject({
        printRequestId: manual.request.id,
        proofVersion: 1,
        interiorGeneration: '1',
        coverGeneration: '2',
        interiorSha256: asset.sha256,
        coverSha256: cover.sha256,
      });
      expect(mockSubmit).not.toHaveBeenCalled();

      await expect(
        getPurchaserPrintOrder(author.authorId, manual.request.id),
      ).resolves.toMatchObject({
        proof: { version: 1, sourcePageCount: 34 },
        canApproveProof: true,
      });
      const release = {
        partnerId: randomUUID(),
        recipient: 'print@example.test',
        previewId: 'a'.repeat(64),
        proofVersion: 1,
        checkedInbox: true as const,
      };
      await expect(
        reserveManualPrint(sent, { ...release, proofVersion: 2 }, actor),
      ).rejects.toMatchObject({ code: 'manual_print_not_ready' });
      await recordPurchaserPrintProofDecision({
        printRequestId: manual.request.id,
        authorId: author.authorId,
        proofVersion: 1,
        decision: 'approve',
      });
      const reviewed = await withPrintTicket(manual.request.id, manual.fulfillment.ticketId!);
      const [partner] = await mockDatabase
        .insert(partners)
        .values({
          name: 'Test printer',
          type: 'printer',
          email: 'print@example.test',
          logoUrl: 'https://example.test/logo',
        })
        .returning();
      const assigned = await assignPrinter(reviewed, partner.id, 1);
      const draft = { subject: 'Print order', bodyText: 'Please print.', proofVersion: 1 };
      const preview = await previewPrinter(assigned, draft);
      expect(preview.bodyText).toContain('Exemplares: 1');
      expect(preview.toEmail).toBe(partner.email);
      await mockDatabase
        .update(partners)
        .set({ email: 'changed@example.test' })
        .where(eq(partners.id, partner.id));
      await expect(previewPrinter(assigned, draft)).rejects.toMatchObject({
        code: 'printer_changed',
      });
      await mockDatabase
        .update(partners)
        .set({ email: partner.email })
        .where(eq(partners.id, partner.id));
      const consent = { actor, checkedInbox: true as const, previewId: preview.previewId };
      await expect(
        sendPrinter(assigned, { ...draft, bodyText: 'Changed' }, consent),
      ).rejects.toMatchObject({ code: 'stale_preview' });
      expect(await releaseDuePartners(manual.request.id)).toEqual([]);
      expect(await eligiblePartnerCount()).toBeGreaterThanOrEqual(1);
      await setPrintSettings(
        {
          defaultProvider: 'none',
          maxEurPerCopy: 40,
          automaticPartnerRelease: true,
          inboxVerified: true,
        },
        actor,
      );
      await Promise.allSettled([
        sendPrinter(assigned, draft, consent),
        releaseDuePartners(manual.request.id),
        sendPrinter(assigned, draft, consent),
      ]);
      const finalized = await withPrintTicket(manual.request.id, manual.fulfillment.ticketId!);
      expect(finalized.fulfillment.status).toBe('manual_sent');
      const manualDispatchUpdate = {
        ticketId: manual.fulfillment.ticketId,
        printRequestId: manual.request.id,
        method: 'POST',
        apiKey: 'admin-key',
        status: 'manual_sent',
      };
      expect(dispatchUpdates).toEqual([manualDispatchUpdate, manualDispatchUpdate]);
      expect(printerEmails).toHaveLength(1);
      expect(printerEmails[0]).toMatchObject({
        toEmail: partner.email,
        proofFiles: {
          interior: { generation: asset.generation, sha256: asset.sha256 },
          cover: { generation: cover.generation, sha256: cover.sha256 },
        },
      });
      await setPrintSettings(
        { defaultProvider: 'none', maxEurPerCopy: 40, automaticPartnerRelease: false },
        actor,
      );
      expect(mockSubmit).not.toHaveBeenCalled();

      const confirmationId = randomUUID();
      const cheapest = { shippingLevel: 'GROUND', totalEur: 20 };
      const fastest = {
        shippingLevel: 'EXPRESS',
        totalEur: 22,
        estimatedArrival: { earliest: '2026-12-03', latest: '2026-12-05' },
      };
      const rates = { cheapest, fastest, options: [cheapest, fastest] };
      await mockDatabase
        .update(printFulfillments)
        .set({
          provider: 'lulu',
          status: 'proof_ready',
          proofSentAt: new Date(),
          proof: {
            interior: asset,
            cover,
            pageCount: 48,
            qaPassed: true,
            qaCriticalCount: 0,
            podPackageId: LULU_SKUS.paperback,
            sourcePageCount: 48,
            normalizedPageCount: 48,
            addedBlankPages: 0,
            coverDimensions: { width: 900, height: 600 },
            interiorValidationId: '111',
            coverValidationId: '222',
          },
          quote: {
            confirmationId,
            podPackageId: LULU_SKUS.paperback,
            normalizedPageCount: 48,
            ...cheapest,
            perCopyEur: 20,
            cheapestShippingLevel: cheapest.shippingLevel,
            fastestShippingLevel: fastest.shippingLevel,
            options: rates.options.map((option) => ({ ...option, perCopyEur: option.totalEur })),
          },
          updatedAt: new Date(),
        })
        .where(eq(printFulfillments.printRequestId, request.id));
      const jobId = String(randomInt(1e12));
      const createdAt = '2026-11-22T12:30:00.000Z';
      const externalId = request.id.slice(0, 8).toUpperCase();
      mockSubmit.mockResolvedValue({
        id: jobId,
        createdAt,
        costs: { currency: 'EUR', total: 20, amountExclTax: '12.345', fees: [] },
        status: 'UNPAID',
        externalId,
        tracking: [],
        lines: [{ external_id: externalId + '-1' }],
      });
      const unreviewed = await withPrintTicket(request.id, fulfillment.ticketId!);
      const sentAt = unreviewed.fulfillment.proofSentAt!;
      await mockDatabase
        .update(printFulfillments)
        .set({
          proofReviews: {
            1: {
              sentAt: sentAt.toISOString(),
              approvedAt: sentAt.toISOString(),
              durationHours: 24,
              deadline: new Date(sentAt.getTime() + 86400000).toISOString(),
              automaticLuluRelease: false,
              proofIdentity: proofReviewIdentity(unreviewed.fulfillment, {
                interior: asset,
                cover,
              }),
            },
          },
        })
        .where(eq(printFulfillments.printRequestId, request.id));
      const initial = await withPrintTicket(request.id, fulfillment.ticketId!);
      const approval = {
        confirmationId,
        confirmedTotalEur: 20,
        proofVersion: 1,
        checkedInbox: true,
      };
      jest.mocked(quoteLuluOrderOptions).mockImplementationOnce(async () => {
        await selectPrintShipping(initial, { ...approval, shippingLevel: 'EXPRESS' });
        return rates;
      });
      await expect(submitPrintOrder(initial, approval, actor)).rejects.toMatchObject({
        code: 'stale_print_attempt',
      });
      expect(mockSubmit).not.toHaveBeenCalled();
      const first = await withPrintTicket(request.id, fulfillment.ticketId!);
      const second = await withPrintTicket(request.id, fulfillment.ticketId!);
      const selectedQuote = first.fulfillment.quote as { confirmationId: string; totalEur: number };
      const selectionApproval = {
        ...approval,
        confirmationId: selectedQuote.confirmationId,
        confirmedTotalEur: selectedQuote.totalEur,
      };
      jest.mocked(quoteLuluOrderOptions).mockResolvedValueOnce(rates).mockResolvedValueOnce(rates);
      const approvals = await Promise.allSettled([
        submitPrintOrder(first, selectionApproval, actor),
        submitPrintOrder(second, selectionApproval, actor),
      ]);
      expect(approvals.filter(({ status }) => status === 'fulfilled')).toHaveLength(1);
      expect(mockSubmit).toHaveBeenCalledTimes(1);
      expect(mockSubmit).toHaveBeenCalledWith(
        expect.objectContaining({ shippingLevel: 'EXPRESS' }),
      );
      const debits = await mockDatabase
        .select({ amountCents: directWalletLedger.amountCents })
        .from(directWalletLedger)
        .where(
          and(
            eq(directWalletLedger.authorId, author.authorId),
            eq(directWalletLedger.kind, 'reserve'),
          ),
        );
      expect(debits.map(({ amountCents }) => amountCents)).toEqual([-2700, -2700]);
      const submitted = await withPrintTicket(request.id, fulfillment.ticketId!);
      expect(submitted.fulfillment).toMatchObject({
        status: 'submitted',
        approvedBy: actor,
        luluExternalId: externalId,
        vendor: { id: jobId, environment: 'production', createdAt },
      });
      expect(dispatchUpdates[2]).toEqual({
        ...manualDispatchUpdate,
        ticketId: fulfillment.ticketId,
        printRequestId: request.id,
        status: 'submitted',
      });
      const [cost] = await mockDatabase
        .select()
        .from(printFulfillmentCosts)
        .where(eq(printFulfillmentCosts.printRequestId, request.id));
      expect(cost).toMatchObject({
        luluJobId: jobId,
        jobCreatedAt: new Date(createdAt),
        currency: 'EUR',
        amountExclTax: '12.345',
        amountEur: '12.35',
        fxRate: '1',
        fxRateDate: '2026-11-22',
      });

      // A paid, already assigned backlog order must not be sent until consent or expiry.
      const backlog = await startPrintCheckout(await newForm(), author);
      const backlogId = backlog.request.id;
      const reread = () => withPrintTicket(backlogId, backlog.fulfillment.ticketId!);
      await assignPrinter(backlog, partner.id, 1);
      const ready = await processPrintProof(backlogId);
      expect(ready.fulfillment.status).toBe('proof_ready');
      await expect(
        setPrintSettings(
          { defaultProvider: 'none', maxEurPerCopy: 40, automaticPartnerRelease: true },
          actor,
        ),
      ).rejects.toMatchObject({ code: 'inbox_verification_required' });
      await setPrintSettings(
        {
          defaultProvider: 'none',
          maxEurPerCopy: 40,
          automaticPartnerRelease: true,
          inboxVerified: true,
        },
        actor,
      );
      expect(await releaseDuePartners(backlogId)).toEqual([]);
      await expect(getPurchaserPrintOrder(author.authorId, backlogId)).resolves.toMatchObject({
        releasePlan: 'automatic',
        reviewStatus: 'awaiting_response',
      });
      const oldSend = new Date(Date.now() - 25 * 3600000);
      await mockDatabase
        .update(printFulfillments)
        .set({
          proofSentAt: oldSend,
          proofReviews: {
            1: {
              sentAt: oldSend.toISOString(),
              deadline: new Date(oldSend.getTime() + 86400000).toISOString(),
              durationHours: 24,
              automaticLuluRelease: false,
              proofIdentity: proofReviewIdentity(ready.fulfillment, { interior: asset, cover }),
            },
          },
        })
        .where(eq(printFulfillments.printRequestId, backlogId));
      ticketActive = false;
      expect(await releaseDuePartners(backlogId)).toEqual([false]);
      expect(printerEmails).toHaveLength(1);
      ticketActive = true;
      delivery = 'uncertain';
      await Promise.all([releaseDuePartners(backlogId), releaseDuePartners(backlogId)]);
      expect(printerEmails).toHaveLength(2);
      expect(dispatchUpdates).toHaveLength(3);
      const uncertain = await reread();
      expect(uncertain.fulfillment.status).toBe('manual_uncertain');
      const vendor = uncertain.fulfillment.vendor as { reservationId: string };
      const verified = { verifiedNotSent: true as const, reason: 'Printer confirmed no delivery' };
      await expect(verifyPrinter(uncertain, actor, randomUUID(), verified)).rejects.toMatchObject({
        code: 'stale_reservation',
      });
      await expect(
        verifyPrinter(uncertain, actor, vendor.reservationId, verified),
      ).rejects.toMatchObject({ code: 'delivery_pending' });
      await mockDatabase
        .update(printFulfillments)
        .set({ vendor: { ...vendor, reservedAt: oldSend.toISOString() } })
        .where(eq(printFulfillments.printRequestId, backlogId));
      const legacyAttempt = await reread();
      legacyAttempt.fulfillment.vendor = {
        reservationId: vendor.reservationId,
        partnerId: partner.id,
        reservedAt: oldSend.toISOString(),
      };
      delivery = 'missing';
      await expect(
        verifyPrinter(legacyAttempt, actor, vendor.reservationId, verified),
      ).rejects.toMatchObject({ code: 'legacy_recipient_unknown' });
      expect(JSON.parse(String(jest.mocked(global.fetch).mock.lastCall?.[1]?.body))).toEqual({
        reservationId: vendor.reservationId,
      });
      delivery = 'sending';
      await expect(
        verifyPrinter(await reread(), actor, vendor.reservationId, verified),
      ).rejects.toMatchObject({ code: 'delivery_pending' });
      delivery = 'failed';
      const retry = await verifyPrinter(await reread(), actor, vendor.reservationId, verified);
      expect(retry.fulfillment.status).toBe('proof_ready');
      expect(await releaseDuePartners(backlogId)).toEqual([]);
      const refreshed = await previewPrinter(retry, draft);
      delivery = 'uncertain';
      const resent = await sendPrinter(retry, draft, {
        ...consent,
        previewId: refreshed.previewId,
      });
      const replacement = (resent.fulfillment.vendor as { reservationId: string }).reservationId;
      expect(replacement).not.toBe(vendor.reservationId);
      delivery = 'sent';
      const reconciled = await verifyPrinter(resent, actor, replacement);
      expect(reconciled.fulfillment.status).toBe('manual_sent');
      expect(printerEmails).toHaveLength(3);
      expect(dispatchUpdates[3]).toEqual({
        ...manualDispatchUpdate,
        ticketId: backlog.fulfillment.ticketId,
        printRequestId: backlogId,
      });

      const urgentOrder = await startPrintCheckout(await newForm(), author);
      const urgentId = urgentOrder.request.id;
      await assignPrinter(urgentOrder, partner.id, 1);
      const readyUrgent = await processPrintProof(urgentId);
      const pickupDraft = {
        ...draft,
        deliveryMethod: 'pickup' as const,
        bodyText: 'Boa tarde, vamos levantar o livro. Obrigado,',
      };
      const urgentPreview = await previewPrinter(readyUrgent, pickupDraft);
      const urgentConsent = { ...consent, previewId: urgentPreview.previewId };
      const urgentReason = 'The customer has a fixed delivery deadline.';
      await expect(sendPrinter(readyUrgent, pickupDraft, urgentConsent)).rejects.toMatchObject({
        code: 'proof_review_pending',
      });
      await expect(
        sendPrinter(
          readyUrgent,
          { ...pickupDraft, deliveryMethod: 'ship' },
          { ...urgentConsent, urgentReason },
        ),
      ).rejects.toMatchObject({ code: 'stale_preview' });
      expect(await releaseDuePartners(urgentId)).toEqual([]);
      rejectDispatchUpdate = true;
      const urgentAttempts = await Promise.allSettled([
        sendPrinter(readyUrgent, pickupDraft, { ...urgentConsent, urgentReason }),
        sendPrinter(readyUrgent, pickupDraft, { ...urgentConsent, urgentReason }),
      ]);
      expect(urgentAttempts.filter(({ status }) => status === 'fulfilled')).toHaveLength(1);
      expect(printerEmails).toHaveLength(4);
      expect(dispatchUpdates).toHaveLength(5);
      expect(dispatchUpdates[4]).toEqual({
        ...manualDispatchUpdate,
        ticketId: urgentOrder.fulfillment.ticketId,
        printRequestId: urgentId,
      });
      expect(JSON.stringify(printerEmails[3])).not.toContain(urgentReason);
      expect(printerEmails[3]).toMatchObject({ bodyText: pickupDraft.bodyText });
      const urgentFinal = await withPrintTicket(urgentId, urgentOrder.fulfillment.ticketId!);
      expect(urgentFinal.fulfillment).toMatchObject({
        status: 'manual_sent',
        approvedBy: actor,
        vendor: { urgentReason, actor, proofVersion: 1, automatic: false },
      });
      await expect(getPurchaserPrintOrder(author.authorId, urgentId)).resolves.toMatchObject({
        reviewStatus: 'awaiting_response',
      });

      await setPrintSettings(
        { defaultProvider: 'none', maxEurPerCopy: 40, automaticPartnerRelease: false },
        actor,
      );
      const legacyRequestId = randomUUID();
      const legacyJobId = String(randomInt(1e12));
      const legacyTicketId = randomUUID();
      const legacyVendor = {
        id: legacyJobId,
        status: 'SHIPPED',
        externalId: legacyRequestId,
        tracking: [],
        lines: [{ external_id: legacyRequestId + '-1' }],
      };
      await mockDatabase
        .insert(printRequests)
        .values({ ...request, id: legacyRequestId, status: 'delivered' });
      await mockDatabase.insert(printFulfillments).values({
        ...submitted.fulfillment,
        printRequestId: legacyRequestId,
        ticketId: legacyTicketId,
        intentId: randomUUID(),
        luluExternalId: null,
        vendor: legacyVendor,
      });
      mockGetLuluJob.mockResolvedValueOnce({ ...legacyVendor, id: '987654321', createdAt });
      const legacy = await withPrintTicket(legacyRequestId, legacyTicketId);
      await reconcilePrintOrder(legacy);
      expect((await withPrintTicket(legacyRequestId, legacyTicketId)).fulfillment.vendor).toEqual(
        legacyVendor,
      );

      mockGetLuluJob.mockResolvedValue({ ...legacyVendor, status: 'DELIVERED', createdAt });
      mockGetLuluJobCosts.mockRejectedValueOnce(new Error('Supplier cost unavailable'));
      await pollLuluCosts();
      const deferred = await withPrintTicket(legacyRequestId, legacyTicketId);
      expect(deferred.fulfillment.vendor).toMatchObject({ environment: 'production', createdAt });
      expect(deferred.fulfillment.nextLuluCostCheckAt?.getTime()).toBeGreaterThan(Date.now());
      await expect(
        mockDatabase
          .select()
          .from(printFulfillmentCosts)
          .where(eq(printFulfillmentCosts.printRequestId, legacyRequestId)),
      ).resolves.toEqual([]);

      mockGetLuluJobCosts.mockResolvedValue({ currency: 'USD', amountExclTax: '24.51', fees: [] });
      jest
        .mocked(fetch)
        .mockResolvedValue(
          new Response('KEY,TIME_PERIOD,OBS_VALUE\nEXR.D.USD.EUR.SP00.A,2026-11-20,1.50\n'),
        );
      await mockDatabase
        .update(printFulfillments)
        .set({ nextLuluCostCheckAt: new Date(0) })
        .where(eq(printFulfillments.printRequestId, legacyRequestId));
      await pollLuluCosts();
      const [usdCost] = await mockDatabase
        .select()
        .from(printFulfillmentCosts)
        .where(eq(printFulfillmentCosts.printRequestId, legacyRequestId));
      expect(usdCost).toMatchObject({
        luluJobId: legacyJobId,
        amountExclTax: '24.51',
        currency: 'USD',
        amountEur: '16.34',
        fxRateDate: '2026-11-20',
        fxRate: '1.50',
      });

      const sandboxId = randomUUID();
      const sandboxTicketId = randomUUID();
      const sandboxJob = {
        id: String(randomInt(1e12)),
        status: 'UNPAID',
        externalId: sandboxId,
        tracking: [],
        lines: [{ external_id: sandboxId + '-1' }],
      };
      await mockDatabase.insert(printRequests).values({ ...request, id: sandboxId });
      await mockDatabase.insert(printFulfillments).values({
        ...submitted.fulfillment,
        printRequestId: sandboxId,
        ticketId: sandboxTicketId,
        intentId: randomUUID(),
        luluExternalId: null,
        vendor: sandboxJob,
      });
      process.env.LULU_PRINT_ENVIRONMENT = 'sandbox';
      mockGetLuluJob.mockResolvedValueOnce({
        ...sandboxJob,
        createdAt,
        costs: { currency: 'EUR', amountExclTax: '3.00', total: 4, fees: [] },
      });
      const sandbox = await reconcilePrintOrder(await withPrintTicket(sandboxId, sandboxTicketId));
      expect(sandbox.fulfillment.vendor).toMatchObject({ environment: 'sandbox', createdAt });
      await expect(
        mockDatabase
          .select()
          .from(printFulfillmentCosts)
          .where(eq(printFulfillmentCosts.printRequestId, sandboxId)),
      ).resolves.toEqual([]);
    } finally {
      jest.restoreAllMocks();
    }
  }, 30_000);

  it.each([32, 33])(
    'freezes an approved %i-page Lulu square purchase, rebinds a correction on hold, and releases once',
    async (manuscriptPageCount) => {
      const pageCount = 33;
      jest.clearAllMocks();
      jest.replaceProperty(process, 'env', {
        ...process.env,
        PRINT_PROOF_BUCKET: 'private-proof',
        PRINT_INTERNAL_AUDIENCE: 'https://webapp.test',
        PRINT_ADMIN_SERVICE_ACCOUNT: 'admin@example.test',
        PRINT_SCHEDULER_SERVICE_ACCOUNT: 'scheduler@example.test',
        DIRECT_PAYMENTS_ENABLED: 'true',
        LULU_PREMIUM_SQUARE_POD_PACKAGE_ID: PREMIUM_SQUARE_PACKAGE,
        LULU_PREMIUM_SQUARE_CUSTOMER_COUNTRIES: 'PT',
        LULU_PAPERBACK_POD_PACKAGE_ID: LULU_SKUS.paperback,
        LULU_HARDCOVER_POD_PACKAGE_ID: LULU_SKUS.hardcover,
        LULU_PRINT_ENVIRONMENT: 'sandbox',
        LULU_PRINT_CLIENT_KEY: 'synthetic-client',
        LULU_PRINT_CONTACT_EMAIL: 'operator@example.test',
        LULU_PRINT_CLIENT_SECRET: 'test-only',
      });
      try {
        const coverPageCount = 34;
        delete process.env.PREMIUM_SQUARE_PRINT_APPROVAL;
        const [author] = await mockDatabase
          .insert(authors)
          .values({
            clerkUserId: randomUUID(),
            email: randomUUID() + '@example.test',
            displayName: 'Square order fixture',
          })
          .returning();
        const storyId = randomUUID();
        const firstRevision = randomUUID();
        const replacement = randomUUID();
        function marker(revision: string, generation: string) {
          return {
            version: 1,
            type: 'premium_children',
            state: 'published',
            revision,
            manifest: {
              key: `${storyId}/premium/revisions/${revision}/manifest.json`,
              generation,
              sha256: 'a'.repeat(64),
              bytes: 1024,
            },
          };
        }
        const originalMarker = marker(firstRevision, '101');
        const correctedMarker = marker(replacement, '102');
        await mockDatabase.insert(stories).values({
          storyId,
          authorId: author.authorId,
          title: 'Square book',
          status: 'published',
          chapterCount: 9,
          features: { premiumBook: originalMarker },
        });
        const [address] = await mockDatabase
          .insert(addresses)
          .values({
            authorId: author.authorId,
            type: 'delivery',
            line1: 'Example 1',
            city: 'Lisboa',
            country: 'PT',
            postalCode: '1000-001',
          })
          .returning();
        await mockDatabase.insert(printProviders).values({
          name: 'Square fixture',
          companyName: 'Square fixture',
          emailAddress: 'print@example.test',
          phoneNumber: '1',
          address: 'Example 1',
          postalCode: '1000-001',
          city: 'Lisboa',
          country: 'PT',
          prices: {},
          availableCountries: ['PT'],
        });
        await mockDatabase.insert(directWallets).values({
          authorId: author.authorId,
          balanceCents: 15000,
        });
        const actor = 'operator@example.test';
        await setPrintSettings(
          { defaultProvider: 'lulu', maxEurPerCopy: 20, hardcoverEnabled: true },
          actor,
        );
        const recipient = {
          name: 'Recipient',
          email: 'receiver@example.test',
          phone_number: '+351210000000',
        };
        const form = {
          storyId,
          shippingId: address.addressId,
          ...(await reservePrintPayment(author, storyId, 'square', 2)),
          numberOfCopies: 2,
          printingOption: {
            serviceCode: 'printedHardCover' as const,
            editionRevision: firstRevision,
          },
          recipient,
        };
        const selection = { storyId, authorId: author.authorId };
        const emails: unknown[] = [];
        const tickets = new Map<string, string>();
        jest.spyOn(global, 'fetch').mockImplementation(async (url, init) => {
          const data = JSON.parse(String(init?.body));
          if (String(url) === 'https://notifications.test/email/print-order-proof') {
            emails.push(data);
            return Response.json({
              success: true,
              data: { deliveryStatus: 'sent', sentAt: new Date().toISOString() },
            });
          }
          expect(String(url)).toBe('https://admin.test/api/tickets/paid-print');
          const printRequestId = data.orderDetails.printRequestId;
          const id = tickets.get(printRequestId) ?? randomUUID();
          tickets.set(printRequestId, id);
          return Response.json({ id, metadata: { printRequestId } });
        });

        await expect(getPublicPrintOptions(selection)).resolves.toMatchObject({
          hardcoverAvailable: false,
          paperbackAvailable: false,
        });
        await expect(startPrintCheckout(form, author)).rejects.toMatchObject({
          code: 'square_print_unavailable',
        });
        expect(tickets.size).toBe(0);
        expect(mockLoadPublished).not.toHaveBeenCalled();
        process.env.PREMIUM_SQUARE_PRINT_APPROVAL = 'sandbox:approval-record-fixture';
        mockLoadPublished.mockImplementation(async (_story, _author, features) => ({
          format: { pageCount: manuscriptPageCount },
          previousRevision:
            features.premiumBook.revision === replacement ? firstRevision : undefined,
        }));
        await expect(getPublicPrintOptions(selection)).resolves.toMatchObject({
          luluDefault: true,
          paperbackAvailable: false,
          hardcoverAvailable: true,
          squareEditionRevision: firstRevision,
        });
        const bought = await Promise.all([
          startPrintCheckout(form, author),
          startPrintCheckout(form, author),
        ]);
        const { request, fulfillment } = bought[0];
        expect(tickets.size).toBe(1);
        expect(bought.filter((order) => !order.duplicate)).toHaveLength(1);
        expect(fulfillment).toMatchObject({
          provider: 'lulu',
          binding: 'hardcover',
          creditsSpent: 0,
        });
        expect(request.printingOptions).toMatchObject({
          extraChapters: 0,
          paidAmountCents: 6700,
          directOrderId: form.directOrderId,
          premiumEdition: { premiumBook: originalMarker, pageCount, manuscriptPageCount },
        });
        const [squareAuthorAfterFirst] = await mockDatabase
          .select({ mobilePhone: authors.mobilePhone })
          .from(authors)
          .where(eq(authors.authorId, author.authorId));
        expect(squareAuthorAfterFirst?.mobilePhone).toBe('+351210000000');

        await mockDatabase
          .update(stories)
          .set({ features: { premiumBook: correctedMarker } })
          .where(eq(stories.storyId, storyId));
        function proof(generation: string) {
          const asset = { bucket: 'b', object: 'o', generation, size: 1, sha256: 'a'.repeat(64) };
          return {
            interior: asset,
            cover: { ...asset, object: 'cover', sha256: 'b'.repeat(64) },
            pageCount,
            coverPageCount,
            qaPassed: true,
            qaCriticalCount: 0,
          };
        }
        mockRenderOrderProof.mockResolvedValue(proof('1'));
        const firstProof = await processPrintProof(request.id);
        expect(firstProof.fulfillment).toMatchObject({ status: 'proof_ready', proofVersion: 1 });
        expect(mockRenderOrderProof.mock.calls[0][0]).toMatchObject({
          premiumBook: originalMarker,
          premiumPageCount: pageCount,
        });
        expect(mockSubmit).not.toHaveBeenCalled();
        const onHold = await setPrintHold(firstProof, 'Customer requested a spelling correction');
        const corrected = await correctSquareEdition(
          onHold,
          {
            expectedRevision: firstRevision,
            correctedRevision: replacement,
            reason: 'Corrected spelling on page 8',
          },
          actor,
        );
        expect(corrected.fulfillment).toMatchObject({
          status: 'held',
          proofVersion: 2,
          proofSentAt: null,
          quote: null,
        });
        await setPrintHold(corrected, null);
        delete process.env.PREMIUM_SQUARE_PRINT_APPROVAL;
        await expect(getPublicPrintOptions(selection)).resolves.toMatchObject({
          hardcoverAvailable: false,
        });
        await expect(
          startPrintCheckout({ ...form, intentId: randomUUID() }, author),
        ).rejects.toMatchObject({ code: 'square_print_unavailable' });
        const paused = await processPrintProof(request.id);
        expect(paused.fulfillment).toMatchObject({ status: 'held', proofVersion: 2 });
        expect(emails).toHaveLength(1);
        process.env.PREMIUM_SQUARE_PRINT_APPROVAL = 'sandbox:approval-record-fixture';
        await setPrintHold(paused, null);
        mockRenderOrderProof.mockResolvedValue(proof('2'));
        const ready = await processPrintProof(request.id);
        expect(ready.fulfillment).toMatchObject({ status: 'proof_ready', proofVersion: 2 });
        expect(mockRenderOrderProof.mock.calls[2][0]).toMatchObject({
          premiumBook: correctedMarker,
          premiumPageCount: pageCount,
        });
        expect(emails).toMatchObject([
          { recipient: { email: author.email }, proofVersion: 1, interiorGeneration: '1' },
          {
            recipient: { email: author.email },
            proofVersion: 2,
            interiorGeneration: '2',
            revised: true,
          },
        ]);
        expect(mockSubmit).not.toHaveBeenCalled();
        const quote = ready.fulfillment.quote as { confirmationId: string; totalEur: number };
        const release = {
          confirmationId: quote.confirmationId,
          confirmedTotalEur: quote.totalEur,
          proofVersion: 2,
          checkedInbox: true,
        };
        await recordPurchaserPrintProofDecision({
          printRequestId: request.id,
          authorId: author.authorId,
          proofVersion: 2,
          decision: 'approve',
        });
        const reviewed = await withPrintTicket(request.id, fulfillment.ticketId!);
        await expect(
          submitPrintOrder(reviewed, { ...release, proofVersion: 1 }, actor),
        ).rejects.toMatchObject({
          code: 'print_not_approved',
        });
        delete process.env.PREMIUM_SQUARE_PRINT_APPROVAL;
        await expect(submitPrintOrder(reviewed, release, actor)).rejects.toMatchObject({
          code: 'square_lulu_customer_unapproved',
        });
        process.env.PREMIUM_SQUARE_PRINT_APPROVAL = 'sandbox:approval-record-fixture';
        const externalId = request.id.slice(0, 8).toUpperCase();
        mockSubmit.mockResolvedValue({
          id: '101',
          status: 'UNPAID',
          externalId,
          tracking: [],
          lines: [{ external_id: externalId + '-1' }],
        });
        const approvals = await Promise.allSettled([
          submitPrintOrder(reviewed, release, actor),
          submitPrintOrder(reviewed, release, actor),
        ]);
        expect(approvals.filter(({ status }) => status === 'rejected')).toMatchObject([
          { reason: { code: 'stale_print_attempt' } },
        ]);
        expect(approvals.filter(({ status }) => status === 'fulfilled')).toHaveLength(1);
        expect(mockSubmit).toHaveBeenCalledTimes(1);
        expect(mockSubmit.mock.calls[0][0]).toMatchObject({
          podPackageId: PREMIUM_SQUARE_PACKAGE,
          copies: 2,
          externalId,
        });
        expect(getLuluCoverDimensions).toHaveBeenCalledTimes(2);
        expect(getLuluCoverDimensions).toHaveBeenCalledWith({
          podPackageId: PREMIUM_SQUARE_PACKAGE,
          pageCount: coverPageCount,
        });
        expect(validateLuluFileDetailed).toHaveBeenCalledWith(
          'interior',
          expect.objectContaining({ pageCount, requirePackageMatch: true }),
          undefined,
          expect.any(Function),
        );
        expect(validateLuluFile).toHaveBeenCalledWith(
          'cover',
          expect.objectContaining({ pageCount: coverPageCount, requirePackageMatch: true }),
          undefined,
          expect.any(Function),
        );
        expect(quoteLuluOrderOptions).toHaveBeenCalledWith(
          expect.objectContaining({
            pageCount: coverPageCount,
            podPackageId: PREMIUM_SQUARE_PACKAGE,
          }),
        );
        const [balance] = await mockDatabase
          .select()
          .from(directWallets)
          .where(eq(directWallets.authorId, author.authorId));
        expect(balance.balanceCents).toBe(8300);
        const debitEntries = await mockDatabase
          .select()
          .from(directWalletLedger)
          .where(eq(directWalletLedger.authorId, author.authorId));
        expect(debitEntries.map(({ amountCents, orderId }) => ({ amountCents, orderId }))).toEqual([
          { amountCents: -6700, orderId: form.directOrderId },
        ]);
      } finally {
        jest.restoreAllMocks();
      }
    },
    30_000,
  );
});
