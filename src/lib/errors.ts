export type ErrorCode =
  | "VALIDATION_ERROR"
  | "UNSUPPORTED_URL"
  | "TIMEOUT"
  | "RATE_LIMITED"
  | "FETCH_FAILED"
  | "PAYLOAD_TOO_LARGE"
  | "CONCURRENCY_LIMIT"
  | "INTERNAL_ERROR";

export class AppError extends Error {
  readonly code: ErrorCode;
  readonly status: number;
  readonly details?: unknown;

  constructor(code: ErrorCode, message: string, status: number, details?: unknown) {
    super(message);
    this.name = "AppError";
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

export function isAppError(err: unknown): err is AppError {
  return err instanceof AppError;
}

export function toErrorBody(
  err: unknown,
  requestId: string,
): { status: number; body: Record<string, unknown> } {
  if (isAppError(err)) {
    return {
      status: err.status,
      body: {
        success: false,
        error: {
          code: err.code,
          message: err.message,
          ...(err.details !== undefined ? { details: err.details } : {}),
        },
        meta: { requestId },
      },
    };
  }

  const message = err instanceof Error ? err.message : "Unexpected error";
  return {
    status: 500,
    body: {
      success: false,
      error: {
        code: "INTERNAL_ERROR" satisfies ErrorCode,
        message,
      },
      meta: { requestId },
    },
  };
}
