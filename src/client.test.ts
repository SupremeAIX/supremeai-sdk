import { describe, it, expect, vi } from 'vitest';
import { SupremeAI, DEFAULT_CHAT_MODEL } from './client.js';
import { parseSseLine, toStreamEvent } from './sse.js';
import {
  SupremeAuthError,
  SupremeCreditError,
  SupremeRateLimitError,
  SupremeStreamError,
} from './errors.js';

/** Builds a fetch stub that streams the given SSE text, optionally split awkwardly. */
function sseFetch(frames: string[], init: ResponseInit = {}) {
  return vi.fn(async () => {
    const encoder = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        for (const f of frames) controller.enqueue(encoder.encode(f));
        controller.close();
      },
    });
    return new Response(stream, { status: 200, ...init });
  }) as unknown as typeof fetch;
}

const opts = (fetchImpl: typeof fetch) => ({
  apiKey: 'sk-supreme-test',
  baseUrl: 'https://example.test',
  fetch: fetchImpl,
});

describe('SSE parsing', () => {
  it('ignores comments, blanks and [DONE]', () => {
    expect(parseSseLine(':heartbeat')).toBeNull();
    expect(parseSseLine('')).toBeNull();
    expect(parseSseLine('data: [DONE]')).toBeNull();
  });

  it('skips a malformed frame rather than throwing', () => {
    expect(parseSseLine('data: {not json')).toBeNull();
  });

  it('normalises the platform\'s historical frame shapes', () => {
    // Bare {token} and {done,content} predate the typed discriminator.
    expect(toStreamEvent({ token: 'hi' })).toEqual({ type: 'token', content: 'hi' });
    expect(toStreamEvent({ done: true, content: 'final' })).toEqual({ type: 'done', content: 'final' });
    expect(toStreamEvent({ error: 'boom' })).toEqual({ type: 'error', error: 'boom' });
  });
});

describe('SupremeAI', () => {
  it('requires an apiKey', () => {
    expect(() => new SupremeAI({ apiKey: '' })).toThrow(/apiKey is required/);
  });

  it('sends chat to the public Setu API with bearer auth and aggregates the OpenAI stream', async () => {
    const f = sseFetch([
      'data: {"choices":[{"delta":{"role":"assistant"}}]}\n\n',
      'data: {"choices":[{"delta":{"content":"Hello "}}]}\n\n',
      'data: {"choices":[{"delta":{"content":"world"},"finish_reason":"stop"}]}\n\n',
      'data: {"choices":[],"usage":{"total_tokens":5}}\n\n',
      'data: [DONE]\n\n',
    ]);
    const supreme = new SupremeAI(opts(f));

    const result = await supreme.chat({ messages: [{ role: 'user', content: 'hi' }] });

    expect(result.text).toBe('Hello world');

    const [url, init] = (f as any).mock.calls[0];
    expect(url).toBe('https://example.test/api/setu/v1/chat/completions');
    expect((init.headers as any).Authorization).toBe('Bearer sk-supreme-test');
  });

  it('defaults the chat model and sends only fields the API reads', async () => {
    const f = sseFetch(['data: [DONE]\n\n']);
    const supreme = new SupremeAI(opts(f));

    await supreme.chat({ messages: [{ role: 'user', content: 'hi' }], maxTokens: 50 });

    const body = JSON.parse((f as any).mock.calls[0][1].body);
    expect(body).toEqual({
      model: DEFAULT_CHAT_MODEL,
      messages: [{ role: 'user', content: 'hi' }],
      max_tokens: 50,
      stream: true,
    });
  });

  it('defaults to the supremeai.services host', async () => {
    const f = sseFetch(['data: [DONE]\n\n']);
    const supreme = new SupremeAI({ apiKey: 'sk-supreme-test', fetch: f });

    await supreme.chat({ messages: [] });
    expect((f as any).mock.calls[0][0]).toBe('https://supremeai.services/api/setu/v1/chat/completions');
  });

  it('reassembles frames split across chunk boundaries', async () => {
    // The boundary lands mid-JSON — a naive split-on-newline loses this.
    const f = sseFetch([
      'data: {"choices":[{"delta":{"con',
      'tent":"split"}}]}\n\ndata: [DONE]\n\n',
    ]);
    const supreme = new SupremeAI(opts(f));

    expect((await supreme.chat({ messages: [] })).text).toBe('split');
  });

  it('pairs tool calls with their results on agent runs', async () => {
    const f = sseFetch([
      'data: {"type":"tool_call","toolCallId":"c1","toolName":"googleSearch","args":{"query":"x"}}\n\n',
      'data: {"type":"tool_result","toolCallId":"c1","toolName":"googleSearch","result":{"hits":2}}\n\n',
      'data: {"type":"token","content":"done"}\n\n',
      'data: {"done":true}\n\n',
    ]);
    const supreme = new SupremeAI(opts(f));

    const { toolCalls } = await supreme.agent({ goal: 'x', sessionId: 's1' });
    expect(toolCalls).toEqual([
      { toolName: 'googleSearch', args: { query: 'x' }, result: { hits: 2 } },
    ]);
  });

  it('prefers the done frame content over concatenated tokens on agent runs', async () => {
    // Agent runs stream progress narration as tokens; `done.content` is the
    // authoritative answer.
    const f = sseFetch([
      'data: {"type":"token","content":"Executing step 1..."}\n\n',
      'data: {"done":true,"content":"The final answer."}\n\n',
    ]);
    const supreme = new SupremeAI(opts(f));

    const result = await supreme.agent({ goal: 'do a thing', sessionId: 's1' });
    expect(result.text).toBe('The final answer.');
  });

  it('sends the goal and defaults to the loop planner', async () => {
    const f = sseFetch(['data: {"done":true,"content":"ok"}\n\n']);
    const supreme = new SupremeAI(opts(f));

    await supreme.agent({ goal: 'research X', sessionId: 's1' });

    const body = JSON.parse((f as any).mock.calls[0][1].body);
    expect(body.text).toBe('research X');
    expect(body.sessionId).toBe('s1');
    expect(body.stream).toBe(true);
    // Omitted rather than sent as undefined, so the server default applies.
    expect('planner' in body).toBe(false);
  });

  it('can opt into the dag planner', async () => {
    const f = sseFetch(['data: {"done":true,"content":"ok"}\n\n']);
    const supreme = new SupremeAI(opts(f));

    await supreme.agent({ goal: 'x', sessionId: 's1', planner: 'dag' });
    expect(JSON.parse((f as any).mock.calls[0][1].body).planner).toBe('dag');
  });

  it('requires a sessionId for agent runs', async () => {
    const supreme = new SupremeAI(opts(sseFetch([])));
    await expect(supreme.agent({ goal: 'x', sessionId: '' })).rejects.toThrow(/sessionId/);
  });

  it('raises an in-stream error rather than returning a truncated answer', async () => {
    const f = sseFetch([
      'data: {"type":"token","content":"partial"}\n\n',
      'data: {"type":"error","error":"provider quota exhausted"}\n\n',
    ]);
    const supreme = new SupremeAI(opts(f));

    await expect(supreme.agent({ goal: 'x', sessionId: 's1' })).rejects.toThrow(SupremeStreamError);
  });

  it('raises an OpenAI-style error frame in a chat stream', async () => {
    const f = sseFetch([
      'data: {"choices":[{"delta":{"content":"partial"}}]}\n\n',
      'data: {"error":{"message":"upstream died"}}\n\n',
    ]);
    const supreme = new SupremeAI(opts(f));

    await expect(supreme.chat({ messages: [] })).rejects.toThrow(/upstream died/);
  });

  it('reads usage with a GET and no body', async () => {
    const report = { object: 'usage', balance: { credits: 120, tokens: 0, total: 120, tier: 'free', available: true } };
    const f = vi.fn(async () => new Response(JSON.stringify(report), { status: 200 })) as unknown as typeof fetch;

    const usage = await new SupremeAI(opts(f)).usage();

    expect(usage.balance?.credits).toBe(120);
    const [url, init] = (f as any).mock.calls[0];
    expect(url).toBe('https://example.test/api/setu/v1/usage');
    expect(init.method).toBe('GET');
    expect(init.body).toBeUndefined();
    expect((init.headers as any).Authorization).toBe('Bearer sk-supreme-test');
  });

  it('maps a rejected key on usage to an auth error', async () => {
    const f = vi.fn(async () => new Response('{"error":{"message":"Invalid API key"}}', { status: 401 })) as unknown as typeof fetch;
    await expect(new SupremeAI(opts(f)).usage()).rejects.toThrow(SupremeAuthError);
  });

  describe('error mapping', () => {
    const failing = (status: number, headers: Record<string, string> = {}) =>
      vi.fn(async () => new Response('nope', { status, headers })) as unknown as typeof fetch;

    it('maps 401 to an auth error', async () => {
      const supreme = new SupremeAI(opts(failing(401)));
      await expect(supreme.chat({ messages: [] })).rejects.toThrow(SupremeAuthError);
    });

    it('maps 402 to a credit error, distinct from a rate limit', async () => {
      const supreme = new SupremeAI(opts(failing(402)));
      await expect(supreme.chat({ messages: [] })).rejects.toThrow(SupremeCreditError);
    });

    it('maps 429 and surfaces retry-after', async () => {
      const supreme = new SupremeAI(opts(failing(429, { 'retry-after': '30' })));
      const err = await supreme.chat({ messages: [] }).catch((e) => e);
      expect(err).toBeInstanceOf(SupremeRateLimitError);
      expect(err.retryAfterMs).toBe(30_000);
    });

    it('uses the message from a JSON error body', async () => {
      const f = vi.fn(async () => new Response(
        JSON.stringify({ error: { message: 'Insufficient credits.', type: 'insufficient_quota' } }),
        { status: 402 },
      )) as unknown as typeof fetch;
      const err = await new SupremeAI(opts(f)).chat({ messages: [] }).catch((e) => e);
      expect(err).toBeInstanceOf(SupremeCreditError);
      expect(err.message).toBe('SUPREME API error 402: Insufficient credits.');
    });
  });
});
