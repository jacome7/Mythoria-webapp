import { timingSafeEqual } from 'node:crypto';
import { NextResponse } from 'next/server';
import { finishDirectEditJob, terminalEditJobSchema } from '@/lib/direct-edit-jobs';

export async function POST(request: Request) {
  const secret = process.env.SGW_WEBHOOK_SECRET;
  if (!secret) return NextResponse.json({ success: false }, { status: 503 });
  const supplied = Buffer.from(request.headers.get('x-sgw-signature') || '');
  const expected = Buffer.from(secret);
  if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) {
    return NextResponse.json({ success: false }, { status: 401 });
  }
  const input = terminalEditJobSchema.safeParse(await request.json().catch(() => null));
  if (!input.success) return NextResponse.json({ success: false }, { status: 400 });
  const job = await finishDirectEditJob(input.data);
  return NextResponse.json({ success: Boolean(job) }, { status: job ? 200 : 404 });
}
