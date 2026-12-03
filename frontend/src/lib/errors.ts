import { ApiError } from './api';

/** Only backend-provided messages are shown; other errors get a generic message. */
export function errorMessage(error: unknown, fallback = 'Something went wrong'): string {
  return error instanceof ApiError ? error.message : fallback;
}

/** Maps backend validation details ({ path, message }) to form fields. */
export function fieldErrors(error: unknown): Record<string, string> {
  if (!(error instanceof ApiError)) return {};
  const result: Record<string, string> = {};
  for (const issue of error.details) {
    const key = issue.path.split('.')[0] ?? '';
    if (key && !(key in result)) result[key] = issue.message;
  }
  return result;
}
