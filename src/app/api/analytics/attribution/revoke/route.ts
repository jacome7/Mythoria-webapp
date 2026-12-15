import { and, eq, inArray, isNull, lt, or, sql } from 'drizzle-orm';
import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { db } from '@/db';
import { analyticsAttributions, analyticsOutbox, analyticsSignupHandoffs } from '@/db/schema';
import { getCurrentAuthor } from '@/lib/auth';
import { revokeGrowthMeasurement } from '@/lib/growth/measurement-server';
import { CONSENT_COOKIE_NAME } from '@/lib/consent';
import { readConsentEvidence } from '@/lib/analytics/consent-server';

export const runtime = 'nodejs';

const withdrawalSchema = z.object({
  scope: z.enum(['analytics', 'advertising']),
  through: z.number().int().positive(),
});

export async function POST(request: NextRequest) {
  const fetchSite = request.headers.get('sec-fetch-site');
  if (fetchSite && fetchSite !== 'same-origin')
    return NextResponse.json({ revoked: false }, { status: 403 });
  const now = new Date();
  const requested = withdrawalSchema.safeParse(await request.json().catch(() => undefined));
  const scopeName = requested.success ? requested.data.scope : 'analytics';
  const cutoff = new Date(
    requested.success ? Math.min(requested.data.through, now.getTime() + 1_000) : now.getTime(),
  );
  const receipt = z.string().uuid().safeParse(request.cookies.get('mythoria_attribution')?.value);
  const author = await getCurrentAuthor().catch(() => null);
  const ownerScope = or(
    receipt.success ? eq(analyticsAttributions.attributionId, receipt.data) : undefined,
    author ? eq(analyticsAttributions.authorId, author.authorId) : undefined,
  );
  const scope =
    ownerScope &&
    and(
      ownerScope,
      lt(
        sql`coalesce(${analyticsAttributions.consentChoiceAt}, ${analyticsAttributions.createdAt})`,
        cutoff,
      ),
      isNull(analyticsAttributions.revokedAt),
    );

  if (scopeName === 'advertising') {
    if (scope) {
      await db
        .update(analyticsAttributions)
        .set({
          advertisingRevokedAt: cutoff,
          oppref: null,
          opprefCapturedAt: null,
          obref: null,
          gclid: null,
          gbraid: null,
          wbraid: null,
          firstClickIdentifier: null,
          firstClickIdentifierKind: null,
        })
        .where(and(scope, isNull(analyticsAttributions.advertisingRevokedAt)));
    }
    return NextResponse.json({ revoked: true });
  }

  if (scope) {
    const revoked = await db.transaction(async (tx) => {
      const revoked = await tx
        .update(analyticsAttributions)
        .set({
          revokedAt: cutoff,
          expiresAt: now,
          oppref: null,
          opprefCapturedAt: null,
          obref: null,
          gclid: null,
          gbraid: null,
          wbraid: null,
          firstClickIdentifier: null,
          firstClickIdentifierKind: null,
          storyShareItemId: null,
          storyShareMethod: null,
          storyShareScope: null,
          storyShareTouchedAt: null,
          storyShareExpiresAt: null,
        })
        .where(scope)
        .returning({
          attributionId: analyticsAttributions.attributionId,
          clientId: analyticsAttributions.clientId,
        });

      const outboxScope = or(
        ...revoked.flatMap(({ attributionId, clientId }) => [
          eq(analyticsOutbox.attributionId, attributionId),
          and(isNull(analyticsOutbox.attributionId), eq(analyticsOutbox.clientId, clientId)),
        ]),
      );
      if (outboxScope) {
        await tx
          .update(analyticsOutbox)
          .set({
            skippedAt: now,
            suppressionReason: 'consent_revoked',
            claimToken: null,
            claimedAt: null,
            clientId: null,
            userId: null,
            sessionId: null,
            pageLocation: null,
            pageReferrer: null,
            consent: null,
            params: {},
            lastError: null,
          })
          .where(
            and(
              outboxScope,
              isNull(analyticsOutbox.deliveredAt),
              isNull(analyticsOutbox.skippedAt),
            ),
          );
      }
      if (revoked.length) {
        const revokedIds = revoked.map((row) => row.attributionId);
        await tx
          .delete(analyticsSignupHandoffs)
          .where(inArray(analyticsSignupHandoffs.attributionId, revokedIds));
        await tx
          .update(analyticsAttributions)
          .set({
            clientId: 'revoked',
            sessionId: null,
            engagementTimeMsec: null,
            latestPath: null,
            latestReferrerPath: null,
            landingSlug: null,
            firstLandingPath: null,
          })
          .where(inArray(analyticsAttributions.attributionId, revokedIds));
      }
      return revoked;
    });

    const receipts = new Set(revoked.map(({ attributionId }) => attributionId));
    if (receipt.success) receipts.add(receipt.data);
    for (const attributionId of receipts) {
      await revokeGrowthMeasurement(attributionId).catch(() => {
        console.warn('[Attribution] Deferred growth measurement cleanup');
      });
    }
  }

  const response = NextResponse.json({ revoked: true });
  const current = readConsentEvidence(request.cookies.get(CONSENT_COOKIE_NAME)?.value);
  if (current && current.consentChoiceAt > cutoff) return response;
  const base = {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax' as const,
    maxAge: 0,
  };
  response.cookies.set('mythoria_attribution', '', { ...base, path: '/' });
  response.cookies.set('mythoria_reader_link', '', {
    ...base,
    path: '/api/analytics/qualified-share',
  });
  return response;
}
