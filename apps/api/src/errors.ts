// Application errors with a machine-readable code; the HTTP layer maps them to the flat error
// body of @fena/shared ({ code, message, requestId, details? }).
import {
  type ApiErrorDetails,
  type DetailedErrorCode,
  type ErrorCode,
  httpStatusForError,
} from '@fena/shared';

export class AppError extends Error {
  override readonly name = 'AppError';
  readonly status: number;

  constructor(
    readonly code: ErrorCode,
    message: string,
    readonly details?: unknown,
    readonly headers: Record<string, string> = {},
  ) {
    super(message);
    this.status = httpStatusForError(code);
  }

  static detailed<C extends DetailedErrorCode>(
    code: C,
    message: string,
    details: ApiErrorDetails<C>,
  ) {
    return new AppError(code, message, details);
  }
}

export const notFound = (
  code: 'ORDER_NOT_FOUND' | 'CUSTOMER_NOT_FOUND' | 'PRODUCT_NOT_FOUND',
  message: string,
) => new AppError(code, message);
