import { errorFromResponse, SupremeStreamError, SupremeTimeoutError } from './errors.js';
import { readEventStream, toOpenAIStreamEvent } from './sse.js';
import type {
  AgentParams,
  ChatParams,
  SupremeClientOptions,
  SupremeResult,
  SupremeStreamEvent,
  UsageReport,
} from './types.js';

const DEFAULT_BASE_URL = 'https://supremeai.services';
const DEFAULT_TIMEOUT_MS = 300_000;
/** Brand alias for the cheapest general chat model (see GET /api/setu/v1/models). */
export const DEFAULT_CHAT_MODEL = 'supreme-chat';
/** Public, OpenAI-compatible chat endpoint. Accepts API keys, unlike the app's /api/chat. */
const CHAT_PATH = '/api/setu/v1/chat/completions';
const USAGE_PATH = '/api/setu/v1/usage';

/**
 * Client for the SUPREME AI platform.
 *
 * Wraps the two surfaces callers actually need — conversational chat (via the
 * public Setu API) and autonomous agent runs — so an integrator never has to
 * hand-roll bearer auth, SSE framing, or the platform's historical event shapes.
 *
 * ```ts
 * const supreme = new SupremeAI({ apiKey: process.env.SUPREME_API_KEY! });
 *
 * const { text } = await supreme.chat({
 *   messages: [{ role: 'user', content: 'Summarise this quarter.' }],
 * });
 *
 * for await (const event of supreme.agentStream({ goal: 'Research X', sessionId })) {
 *   if (event.type === 'token') process.stdout.write(event.content);
 * }
 * ```
 */
export class SupremeAI {
  private readonly apiKey: string;
  private readonly baseUrl: string;
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;

  constructor(options: SupremeClientOptions) {
    if (!options?.apiKey) {
      throw new Error('SupremeAI: apiKey is required');
    }
    this.apiKey = options.apiKey;
    this.baseUrl = (options.baseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/, '');
    this.fetchImpl = options.fetch ?? globalThis.fetch;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;

    if (typeof this.fetchImpl !== 'function') {
      throw new Error('SupremeAI: no fetch implementation available — pass one via options.fetch');
    }
  }

  // -------------------------------------------------------------------------
  // Chat
  // -------------------------------------------------------------------------

  /**
   * Streams a conversational turn, yielding typed events as they arrive.
   *
   * Goes through the public Setu chat API, which speaks the OpenAI streaming
   * format; frames are normalised to the same `token` events as agent runs.
   */
  async *chatStream(params: ChatParams): AsyncGenerator<SupremeStreamEvent, void, unknown> {
    const response = await this.post(CHAT_PATH, this.chatBody(params), params.signal);
    yield* readEventStream(response, toOpenAIStreamEvent);
  }

  /**
   * Runs a conversational turn and returns the aggregated result.
   * Convenience over `chatStream` for callers that only want the final text.
   */
  async chat(params: ChatParams): Promise<SupremeResult> {
    return collect(this.chatStream(params));
  }

  // -------------------------------------------------------------------------
  // Agent
  // -------------------------------------------------------------------------

  /**
   * Streams an autonomous agent run.
   *
   * Beyond `token` frames this emits `tool_call` / `tool_result` and, for the
   * DAG planner, `agent_step` / `agent_link` — enough to render a live trace of
   * what the agent is doing rather than just its prose.
   */
  async *agentStream(params: AgentParams): AsyncGenerator<SupremeStreamEvent, void, unknown> {
    if (!params.sessionId) {
      throw new Error('SupremeAI: agent runs require a sessionId');
    }
    const response = await this.post('/api/agent', this.agentBody(params), params.signal);
    yield* readEventStream(response);
  }

  /** Runs an agent task to completion and returns the aggregated result. */
  async agent(params: AgentParams): Promise<SupremeResult> {
    return collect(this.agentStream(params));
  }

  // -------------------------------------------------------------------------
  // Account
  // -------------------------------------------------------------------------

  /**
   * Credit balance, plan, and this key's spend and caps. Costs no credits, so
   * it also works as a "is this key valid?" check.
   */
  async usage(options: { signal?: AbortSignal } = {}): Promise<UsageReport> {
    const response = await this.request('GET', USAGE_PATH, undefined, options.signal);
    return (await response.json()) as UsageReport;
  }

  // -------------------------------------------------------------------------
  // Internals
  // -------------------------------------------------------------------------

  private chatBody(params: ChatParams): Record<string, unknown> {
    // Only fields the Setu chat route forwards upstream.
    return prune({
      model: params.model ?? DEFAULT_CHAT_MODEL,
      messages: params.messages,
      temperature: params.temperature,
      max_tokens: params.maxTokens,
      stream: true,
    });
  }

  private agentBody(params: AgentParams): Record<string, unknown> {
    return prune({
      // The route reads the goal from `text`, falling back to the last user
      // message. Sending both keeps it unambiguous.
      text: params.goal,
      messages: params.messages ?? [{ role: 'user', content: params.goal }],
      sessionId: params.sessionId,
      model: params.model,
      systemPrompt: params.systemPrompt,
      projectId: params.projectId,
      planner: params.planner,
      agentToolScope: params.agentToolScope,
      stream: true,
    });
  }

  private post(path: string, body: Record<string, unknown>, signal?: AbortSignal): Promise<Response> {
    return this.request('POST', path, body, signal);
  }

  private async request(
    method: 'GET' | 'POST',
    path: string,
    body: Record<string, unknown> | undefined,
    signal?: AbortSignal,
  ): Promise<Response> {
    // Own timer, linked to the caller's signal so either can cancel.
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    const onAbort = () => controller.abort();
    signal?.addEventListener('abort', onAbort, { once: true });

    let response: Response;
    try {
      response = await this.fetchImpl(`${this.baseUrl}${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${this.apiKey}`,
          ...(body
            ? { 'Content-Type': 'application/json', Accept: 'text/event-stream' }
            : { Accept: 'application/json' }),
        },
        body: body ? JSON.stringify(body) : undefined,
        signal: controller.signal,
      });
    } catch (err: any) {
      // A caller-initiated abort is not our timeout — don't mislabel it.
      if (err?.name === 'AbortError' && !signal?.aborted) {
        throw new SupremeTimeoutError(this.timeoutMs);
      }
      throw err;
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    }

    if (!response.ok) {
      throw await errorFromResponse(response);
    }
    return response;
  }
}

/** Drops undefined keys so the server sees an absent field, not an explicit null. */
function prune(obj: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v !== undefined) out[k] = v;
  }
  return out;
}

/**
 * Folds a stream into a single result.
 *
 * Prefers the `done` frame's `content` when present: on agent runs that is the
 * authoritative final answer, whereas concatenated tokens can also contain
 * progress narration. Falls back to the accumulated tokens otherwise.
 */
async function collect(
  stream: AsyncGenerator<SupremeStreamEvent, void, unknown>,
): Promise<SupremeResult> {
  let text = '';
  let finalContent: string | undefined;
  let provider: string | undefined;
  let sessionId: string | undefined;
  const calls = new Map<string, { toolName: string; args?: unknown; result?: unknown }>();

  for await (const event of stream) {
    switch (event.type) {
      case 'token':
        text += event.content;
        break;
      case 'tool_call':
        calls.set(event.toolCallId, { toolName: event.toolName, args: event.args });
        break;
      case 'tool_result': {
        const existing = calls.get(event.toolCallId);
        if (existing) existing.result = event.result;
        else calls.set(event.toolCallId, { toolName: event.toolName, result: event.result });
        break;
      }
      case 'provider':
        provider = event.provider;
        break;
      case 'session_id':
        sessionId = event.sessionId;
        break;
      case 'error':
        // Surface rather than returning a silently truncated answer.
        throw new SupremeStreamError(event.error);
      case 'done':
        if (event.content) finalContent = event.content;
        break;
      default:
        break;
    }
  }

  return {
    text: finalContent ?? text,
    toolCalls: [...calls.values()],
    provider,
    sessionId,
  };
}
