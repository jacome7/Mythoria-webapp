import { startDirectEditJob } from '@/lib/direct-edit-jobs';
import { directHttpError } from '@/lib/direct-payments/http';
export async function POST(request: Request) {
  try {
    return await startDirectEditJob(request, await request.json(), 'translation');
  } catch (error) {
    return directHttpError(error);
  }
}
