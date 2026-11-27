export { SupremeAI, DEFAULT_CHAT_MODEL } from './client.js';
export {
  SupremeError,
  SupremeAPIError,
  SupremeAuthError,
  SupremePermissionError,
  SupremeCreditError,
  SupremeRateLimitError,
  SupremeTimeoutError,
  SupremeStreamError,
} from './errors.js';
export { parseSseLine, toStreamEvent, toOpenAIStreamEvent, readEventStream } from './sse.js';
export type {
  SupremeClientOptions,
  ChatRole,
  ChatMessage,
  ChatParams,
  AgentParams,
  SupremeResult,
  UsageReport,
  SupremeStreamEvent,
  TokenEvent,
  ToolCallEvent,
  ToolResultEvent,
  AgentStepEvent,
  AgentLinkEvent,
  ThoughtTraceEvent,
  SessionIdEvent,
  ProviderEvent,
  StreamErrorEvent,
  DoneEvent,
} from './types.js';
