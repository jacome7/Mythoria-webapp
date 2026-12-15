import { auth, currentUser } from '@clerk/nextjs/server';
import { z } from 'zod';
import { privateJson, requireSameOrigin } from '@/lib/referrals/http';
import { ReferralError } from '@/lib/referrals/policy';
import { invitationPreference } from '@/lib/trustpilot/preferences';

const update = z.strictObject({
  granted: z.boolean(),
  revision: z.string().regex(/^[0-9a-f]{64}$/),
});
async function preference(request: Request, write: boolean) {
  try {
    if (write) requireSameOrigin(request);
    const { userId } = await auth();
    if (!userId) return privateJson(null, 401);
    const storyId = z
      .uuid()
      .optional()
      .parse(new URL(request.url).searchParams.get('storyId') ?? undefined);
    const change = write ? update.parse(await request.json()) : undefined;
    // A profile address can be edited. Only bind a new grant to a verified Clerk mailbox.
    let verifiedEmail: string | undefined;
    if (change?.granted) {
      const identity = await currentUser();
      const email = identity?.emailAddresses.find(
        (address) => address.id === identity.primaryEmailAddressId,
      );
      if (identity?.id !== userId || !email || email.verification?.status !== 'verified')
        return privateJson(null, 409);
      verifiedEmail = email.emailAddress;
    }
    const result = await invitationPreference(userId, storyId, change, verifiedEmail);
    return privateJson(result.body, result.status);
  } catch (error) {
    if (error instanceof ReferralError) return privateJson(null, error.status);
    if (error instanceof SyntaxError || error instanceof z.ZodError) return privateJson(null, 400);
    return privateJson(null, 503);
  }
}
export function GET(request: Request) {
  return preference(request, false);
}
export function PATCH(request: Request) {
  return preference(request, true);
}
