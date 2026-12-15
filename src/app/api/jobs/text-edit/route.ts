import { startDirectEditJob } from '@/lib/direct-edit-jobs';
import { directHttpError } from '@/lib/direct-payments/http';
export async function POST(request: Request) {
  try {
    return await startDirectEditJob(request, await request.json(), 'text_edit');
  } catch (error) {
    return directHttpError(error);
  }
}
