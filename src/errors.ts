/**
 * Typed errors, so callers can branch on failure kind instead of matching on
 * message strings. The status mapping follows what the platform's routes
 * actually return — notably 402, which the agent and chat paths raise when a
 * user's credits are depleted and which callers usually want to handle
 * differently from a generic failure.
 */

/**
 * Pulls the human-readable message out of a JSON error body — the Setu API
 * sends `{ error: { message } }`, other routes `{ error: "..." }`. Falls back
 * to the raw text so nothing the server said is lost.
 */
function messageFromBody(body: string): string {
  if (!body) return '(empty body)';
  try {
    const parsed = JSON.parse(body);
    const err = parsed?.error;
    const message = typeof err === 'string' ? err : err?.message ?? parsed?.message;
    if (typeof message === 'string' && message) return message;
  } catch {
    // Not JSON: use the text as-is.
  }
  return body;
}

export class SupremeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SupremeError';
  }
}

/** Non-2xx response from the platform. */
export class SupremeAPIError extends SupremeError {
  readonly status: number;
  readonly body: string;
  readonly requestId?: string;

  constructor(status: number, body: string, requestId?: string) {
    super(`SUPREME API error ${status}: ${messageFromBody(body)}`);
    this.name = 'SupremeAPIError';
    this.status = status;
    this.body = body;
    this.requestId = requestId;
  }
}

/** 401 — missing, malformed, or rejected credential. */
export class SupremeAuthError extends SupremeAPIError {
  constructor(body: string, requestId?: string) {
    super(401, body, requestId);
    this.name = 'SupremeAuthError';
  }
}

/** 403 — authenticated, but the key's scopes or tier don't permit this. */
export class SupremePermissionError extends SupremeAPIError {
  constructor(body: string, requestId?: string) {
    super(403, body, requestId);
    this.name = 'SupremePermissionError';
  }
}

/**
 * 402 — the account is out of credits. Distinct from a rate limit: waiting
 * does not help, the user has to top up.
 */
export class SupremeCreditError extends SupremeAPIError {
  constructor(body: string, requestId?: string) {
    super(402, body, requestId);
    this.name = 'SupremeCreditError';
  }
}

/** 429 — rate limited. `retryAfterMs` is populated when the server sends the header. */
export class SupremeRateLimitError extends SupremeAPIError {
  readonly retryAfterMs?: number;

  constructor(body: string, retryAfterMs?: number, requestId?: string) {
    super(429, body, requestId);
    this.name = 'SupremeRateLimitError';
    this.retryAfterMs = retryAfterMs;
  }
}

/** The request exceeded `timeoutMs`, or the caller aborted it. */
export class SupremeTimeoutError extends SupremeError {
  constructor(timeoutMs: number) {
    super(`SUPREME request timed out after ${timeoutMs}ms`);
    this.name = 'SupremeTimeoutError';
  }
}

/**
 * An `{ type: 'error' }` frame arrived inside an otherwise-200 stream.
 * Streaming failures do not surface as HTTP status codes, so without this they
 * would be silently indistinguishable from a short response.
 */
export class SupremeStreamError extends SupremeError {
  constructor(message: string) {
    super(`SUPREME stream error: ${message}`);
    this.name = 'SupremeStreamError';
  }
}

/** Builds the right error subclass for a failed response. */
export async function errorFromResponse(response: Response): Promise<SupremeAPIError> {
  const body = await response.text().catch(() => '');
  const requestId = response.headers.get('x-request-id') ?? undefined;

  switch (response.status) {
    case 401:
      return new SupremeAuthError(body, requestId);
    case 402:
      return new SupremeCreditError(body, requestId);
    case 403:
      return new SupremePermissionError(body, requestId);
    case 429: {
      const header = response.headers.get('retry-after');
      const retryAfterMs = header ? Number(header) * 1000 : undefined;
      return new SupremeRateLimitError(body, Number.isFinite(retryAfterMs!) ? retryAfterMs : undefined, requestId);
    }
    default:
      return new SupremeAPIError(response.status, body, requestId);
  }
}
