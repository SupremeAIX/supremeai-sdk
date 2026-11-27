/**
 * Public types for the SUPREME AI client SDK.
 *
 * Every shape here mirrors what the platform's HTTP routes actually send and
 * accept (`/api/setu/v1/chat/completions`, `/api/agent`) rather than an
 * idealised contract — if a field is listed, the server reads or emits it today.
 */

export interface SupremeClientOptions {
  /**
   * A SUPREME AI key: a project key (`sup_live_…`, chat and usage) or a
   * personal key (`sk-supreme-…`, also agent runs). A Firebase ID token works
   * too. Sent as `Authorization: Bearer <token>`; the platform tells them apart
   * by prefix and resolves scopes, tier and spend caps from the key.
   */
  apiKey: string;
  /** Defaults to `https://supremeai.services`. Point at `http://localhost:3000` for local dev. */
  baseUrl?: string;
  /** Injectable for tests, proxies, or non-standard runtimes. Defaults to global `fetch`. */
  fetch?: typeof fetch;
  /** Per-request timeout in milliseconds. Default 300000 (agent runs are long). */
  timeoutMs?: number;
}

export type ChatRole = 'user' | 'assistant' | 'system';

export interface ChatMessage {
  role: ChatRole;
  content: string;
}

/**
 * A chat turn through the public Setu chat API
 * (`POST /api/setu/v1/chat/completions`). Only fields that route forwards to
 * the model are offered here.
 */
export interface ChatParams {
  messages: ChatMessage[];
  /**
   * Model id or alias. Defaults to `supreme-chat` (the cheapest general model).
   * Others: `supreme-reasoner`, `supreme-fast`; the full list is at
   * `GET /api/setu/v1/models`. Your plan decides which models you may use.
   */
  model?: string;
  temperature?: number;
  /** Upper bound on reply length. The server also caps it by plan. */
  maxTokens?: number;
  signal?: AbortSignal;
}

export interface AgentParams {
  /** The task. Sent as `text`; the server also accepts a trailing user message. */
  goal: string;
  /**
   * Required by the agent route — it is the correlation id for the run's
   * execution graph and trace events, and the conversation id for persistence.
   */
  sessionId: string;
  /** Prior turns, so a follow-up resolves against what was already said. */
  messages?: ChatMessage[];
  model?: string;
  systemPrompt?: string;
  projectId?: string;
  /**
   * Agent architecture. `loop` (default) lets the model choose tools turn by
   * turn; `dag` uses the plan-then-execute graph planner, which fixes a plan up
   * front and is resumable from a checkpoint.
   */
  planner?: 'loop' | 'dag';
  /** Restrict the run to a subset of the tool catalog. */
  agentToolScope?: string[];
  signal?: AbortSignal;
}

// ---------------------------------------------------------------------------
// Stream events
// ---------------------------------------------------------------------------

/** A chunk of assistant text. */
export interface TokenEvent {
  type: 'token';
  content: string;
}

/** The model decided to call a tool. Arguments may be partial until `tool_result`. */
export interface ToolCallEvent {
  type: 'tool_call';
  toolCallId: string;
  toolName: string;
  args?: unknown;
  /** Present on agent runs: the execution-graph node this call belongs to. */
  taskId?: string;
}

/** A tool finished. `result` is the tool's own payload. */
export interface ToolResultEvent {
  type: 'tool_result';
  toolCallId: string;
  toolName: string;
  result?: unknown;
  taskId?: string;
}

/** Agent runs only: a step entered the execution graph. */
export interface AgentStepEvent {
  type: 'agent_step';
  step: {
    id: string;
    label: string;
    detail?: string;
    status: string;
    dependencies?: string[];
    agent?: string;
    toolToRun?: string;
    sequence?: number;
  };
}

/** Agent runs only: a causal edge between two steps. */
export interface AgentLinkEvent {
  type: 'agent_link';
  parentId: string;
  childId: string;
}

/** Model reasoning trace, when the provider exposes one. Not assistant output. */
export interface ThoughtTraceEvent {
  type: 'thought_trace';
  content: string;
}

/** Server-assigned session id, when the client did not supply one. */
export interface SessionIdEvent {
  type: 'session_id';
  sessionId: string;
}

/** Which provider actually served the request, after any failover. */
export interface ProviderEvent {
  type: 'provider';
  provider: string;
  tier?: string;
}

/** A recoverable, in-stream error. The stream may still continue. */
export interface StreamErrorEvent {
  type: 'error';
  error: string;
}

/** Terminal frame. `content` carries the full final text on agent runs. */
export interface DoneEvent {
  type: 'done';
  content?: string;
}

export type SupremeStreamEvent =
  | TokenEvent
  | ToolCallEvent
  | ToolResultEvent
  | AgentStepEvent
  | AgentLinkEvent
  | ThoughtTraceEvent
  | SessionIdEvent
  | ProviderEvent
  | StreamErrorEvent
  | DoneEvent;

/**
 * What the calling key has used and may still spend (`GET /api/setu/v1/usage`).
 * Field names match the API response. Calling it costs no credits.
 */
export interface UsageReport {
  object: 'usage';
  principal: { type: string; key_id: string | null; project_id: string | null };
  /** Per-key spend and caps; null for sessions. */
  key: {
    id: string;
    spend_month_credits: number;
    spend_total_credits: number;
    monthly_cap_credits: number | null;
    total_cap_credits: number | null;
    remaining_month_credits: number | null;
    remaining_total_credits: number | null;
  } | null;
  account: {
    total_requests: number;
    total_tokens: number;
    requests_7d: number;
    requests_7d_change_pct: number | null;
    last_request_at: string | null;
  };
  /** Credit balance and plan; null when the server could not read it. */
  balance: {
    /** Credits you can spend. */
    credits: number;
    /** Token allowance, when your plan has one. */
    tokens: number;
    /** credits + tokens. */
    total: number;
    /** Your plan, e.g. `free`, `pro`. */
    tier: string;
    /** Whether the balance could be read (not an amount). */
    available: boolean;
  } | null;
}

/** Aggregated result of a non-streaming call. */
export interface SupremeResult {
  /** Full assistant text, concatenated from every token frame. */
  text: string;
  /** Every tool the run invoked, in order. */
  toolCalls: Array<{ toolName: string; args?: unknown; result?: unknown }>;
  /** Provider that served the request, when reported. */
  provider?: string;
  sessionId?: string;
}
