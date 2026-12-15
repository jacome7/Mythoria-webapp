// Isolated welcome email trigger for testability
export interface WelcomeEmailParams {
  authorId: string;
  email: string;
  name: string;
  locale: string;
}

export async function triggerWelcomeEmailSafe(params: WelcomeEmailParams) {
  try {
    const { notificationFetch } = await import('@/lib/notification-client');
    const language = params.locale || 'en-US';
    // Pass both authorId and entityId (same value) using the internal author UUID so notification-engine can
    // dedupe on (templateId, entityId). 'entityId' is the canonical dedupe key. We also retain authorId for
    // downstream enrichment if needed.
    const body = {
      templateId: 'welcome',
      authorId: params.authorId,
      entityId: params.authorId,
      recipients: [{ email: params.email, name: params.name || undefined, language }],
      variables: {
        name: params.name || undefined,
        directWelcome: true,
      },
    };
    const res = await notificationFetch('/email/template', {
      method: 'POST',
      headers: { 'Idempotency-Key': `welcome:${params.authorId}` },
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      const text = await res.text();
      console.warn('Welcome email API responded non-OK', res.status, text);
    } else {
      console.log('Welcome email accepted (template)', {
        authorId: params.authorId,
      });
    }
  } catch (err) {
    console.warn(
      'Welcome email trigger failed (ignored)',
      err instanceof Error ? err.message : err,
    );
  }
}
