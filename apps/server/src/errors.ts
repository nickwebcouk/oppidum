export class HttpError extends Error {
  status: number;
  code: string;
  extra?: Record<string, unknown>;
  constructor(status: number, code: string, message: string, extra?: Record<string, unknown>) {
    super(message);
    this.status = status;
    this.code = code;
    this.extra = extra;
  }
}

export function badRequest(message: string, code = 'BAD_REQUEST'): HttpError {
  return new HttpError(400, code, message);
}
export function unauthorized(message = 'Sign in required', code = 'UNAUTHORIZED'): HttpError {
  return new HttpError(401, code, message);
}
export function forbidden(message = 'Not allowed', code = 'FORBIDDEN'): HttpError {
  return new HttpError(403, code, message);
}
export function notFound(message = 'Not found', code = 'NOT_FOUND'): HttpError {
  return new HttpError(404, code, message);
}
export function conflict(message: string, code = 'CONFLICT', extra?: Record<string, unknown>): HttpError {
  return new HttpError(409, code, message, extra);
}
