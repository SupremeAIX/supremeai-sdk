import type { SupremeStreamEvent } from './types.js';

/**
 * SSE decoding for the platform's streaming routes.
 *
 * The server writes `data: {json}\n\n` frames. Two details make a naive
 * split-on-newline wrong, and both are handled here:
 *
 *  1. A chunk boundary can land mid-line, so the trailing partial line must be
 *     carried into the next read rather than parsed.
 *  2. Not every frame is well-formed under load, and one bad frame must not
 *     abort an otherwise healthy stream — malformed lines are skipped.
 */

/** Parses one `data:` line. Returns null for comments, blanks, and `[DONE]`. */
export function parseSseLine(line: string): unknown | null {
  const trimmed = line.trim();
  if (!trimmed || trimmed.startsWith(':')) return null;
  if (!trimmed.startsWith('data:')) return null;

  const payload = trimmed.slice(5).trim();
  if (!payload || payload === '[DONE]') return null;

  try {
    return JSON.parse(payload);
  } catch {
    return null;
  }
}

/**
 * Normalises a decoded frame into a typed event.
 *
 * The platform emits a few historical shapes — `{done: true, content}` rather
 * than `{type: 'done'}`, and a bare `{token: "..."}` alongside
 * `{type:'token', content}`. Both are mapped here so consumers only ever deal
 * with the documented union.
 */
export function toStreamEvent(raw: any): SupremeStreamEvent | null {
  if (!raw || typeof raw !== 'object') return null;

  if (raw.done === true) {
    return { type: 'done', content: typeof raw.content === 'string' ? raw.content : undefined };
  }
  if (typeof raw.token === 'string' && raw.token) {
    return { type: 'token', content: raw.token };
  }
  if (typeof raw.type === 'string') {
    return raw as SupremeStreamEvent;
  }
  // `{ error }` with no discriminator is emitted by some error paths.
  if (typeof raw.error === 'string') {
    return { type: 'error', error: raw.error };
  }
  return null;
}

/**
 * Normalises one OpenAI-format chunk (the Setu chat API) into a typed event.
 *
 * `choices[0].delta.content` becomes a `token`; an `{ error }` frame becomes an
 * `error` so a stream that dies halfway is raised, not returned as short text.
 * Role-only, finish-reason and usage chunks carry no text and are skipped.
 */
export function toOpenAIStreamEvent(raw: any): SupremeStreamEvent | null {
  if (!raw || typeof raw !== 'object') return null;

  if (raw.error) {
    const message = typeof raw.error === 'string' ? raw.error : raw.error.message;
    return { type: 'error', error: typeof message === 'string' && message ? message : 'Unknown stream error' };
  }
  const content = raw.choices?.[0]?.delta?.content;
  if (typeof content === 'string' && content) {
    return { type: 'token', content };
  }
  return null;
}

/** Yields typed events from an SSE response body. */
export async function* readEventStream(
  response: Response,
  toEvent: (raw: unknown) => SupremeStreamEvent | null = toStreamEvent,
): AsyncGenerator<SupremeStreamEvent, void, unknown> {
  if (!response.body) {
    throw new Error('SUPREME: response has no body to stream');
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;

      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      // Keep the trailing partial line for the next chunk.
      buffer = lines.pop() ?? '';

      for (const line of lines) {
        const event = toEvent(parseSseLine(line));
        if (event) yield event;
      }
    }

    // Flush whatever the final chunk left behind.
    const tail = toEvent(parseSseLine(buffer));
    if (tail) yield tail;
  } finally {
    reader.releaseLock();
  }
}
