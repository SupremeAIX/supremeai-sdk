# @supremeai/sdk

Official TypeScript SDK for [SUPREME AI](https://supremeai.services).

Two things, with typed streaming and typed errors:

- **Chat**: talk to a model through the public Setu API.
- **Agent runs**: give a goal; the agent plans, uses tools, and answers.

```bash
npm install @supremeai/sdk
```

Works in Node.js 18+ and any runtime with `fetch` (browsers, Deno, Bun, edge functions). No dependencies.

## 1. Get an API key

Sign in at [supremeai.services](https://supremeai.services) and create a key. There are two kinds:

| Key | Where to create it | Works for |
|---|---|---|
| Project key (`sup_live_…`) | [This link](https://supremeai.services/setu/keys?preset=sdk) (opens the form with Chat and Usage allowed) | Chat and usage |
| Personal key (`sk-supreme-…`) | **Settings → API Keys** | Chat, usage and agent runs |

Keep it secret: put it in an environment variable, never in code you share or ship to a browser. If a key was ever pasted somewhere public, delete it and create a new one.

Usage is paid from your SUPREME AI credits, and your plan decides which models you may use.

## 2. Chat

```ts
import { SupremeAI } from '@supremeai/sdk';

const supreme = new SupremeAI({ apiKey: process.env.SUPREME_API_KEY! });

const { text } = await supreme.chat({
  messages: [{ role: 'user', content: 'Explain photosynthesis in two sentences.' }],
});

console.log(text);
```

### Options

| Option | Default | Meaning |
|---|---|---|
| `messages` | required | The conversation so far: `{ role: 'system' \| 'user' \| 'assistant', content }` |
| `model` | `supreme-chat` | Model id or alias (see below) |
| `temperature` | model default | Higher = more creative, lower = more focused |
| `maxTokens` | server default | Upper limit on reply length (your plan also caps it) |
| `signal` | none | An `AbortSignal` to cancel |

### Models

| Alias | Good for |
|---|---|
| `supreme-chat` | Everyday chat. Cheapest. The default. |
| `supreme-reasoner` | Harder problems that need step-by-step thinking |
| `supreme-fast` | Quick replies |

The live list for your key: `GET https://supremeai.services/api/setu/v1/models`.

### Streaming

`chat()` waits for the full answer. `chatStream()` gives you the words as they arrive:

```ts
for await (const event of supreme.chatStream({ messages })) {
  if (event.type === 'token') process.stdout.write(event.content);
}
```

### Using other tools?

The chat API also works with OpenAI-compatible tools and libraries: set the base URL to `https://supremeai.services/api/setu/v1` and use your SUPREME AI key.

## 3. Agent runs

An agent gets a goal, decides which tools to use (search, code and more), and returns the answer plus every tool it called. `sessionId` is any id you choose; it groups the run's steps and lets a follow-up continue the same conversation.

```ts
const result = await supreme.agent({
  goal: 'Find the current population of Kathmandu and cite a source.',
  sessionId: 'my-session-1',
});

console.log(result.text);
console.log(result.toolCalls); // [{ toolName, args, result }, ...]
```

Stream it to show live progress:

```ts
for await (const event of supreme.agentStream({ goal, sessionId })) {
  switch (event.type) {
    case 'token':       process.stdout.write(event.content); break;
    case 'tool_call':   console.log('→ using', event.toolName); break;
    case 'tool_result': console.log('✓ done', event.toolName); break;
  }
}
```

| Planner | Behaviour |
|---|---|
| `loop` (default) | Picks tools one at a time, looking at each result first. A simple greeting uses no tools. |
| `dag` | Makes a full plan first, then runs it. Also emits `agent_step` / `agent_link` events for drawing the plan. |

```ts
await supreme.agent({ goal, sessionId, planner: 'dag' });
```

## 4. Credits and usage

Check your balance and this key's spending. This call is free, so it is also a quick way to test that a key works.

```ts
const usage = await supreme.usage();

console.log(usage.balance?.credits); // credits left
console.log(usage.balance?.tier);    // your plan
console.log(usage.key?.spend_month_credits); // what this key spent this month
```

## Errors

Every failure is a typed error, so you can react to the kind of problem:

| Class | When |
|---|---|
| `SupremeAuthError` (401) | Key missing, wrong, or revoked |
| `SupremeCreditError` (402) | Out of credits. Top up; retrying won't help. |
| `SupremePermissionError` (403) | Your key or plan doesn't allow this (for example the model) |
| `SupremeRateLimitError` (429) | Too many requests. `retryAfterMs` says how long to wait, when known. |
| `SupremeAPIError` | Any other error response. Has `status` and `body`. |
| `SupremeTimeoutError` | No answer within `timeoutMs` |
| `SupremeStreamError` | The answer broke off in the middle of streaming |

`SupremeStreamError` matters: a stream that dies halfway would otherwise look like a short answer. The SDK raises it instead of handing you half a reply.

```ts
import { SupremeCreditError, SupremeRateLimitError } from '@supremeai/sdk';

try {
  await supreme.chat({ messages });
} catch (err) {
  if (err instanceof SupremeCreditError) showTopUpScreen();
  else if (err instanceof SupremeRateLimitError) retryLater(err.retryAfterMs);
  else throw err;
}
```

## Client options

```ts
const supreme = new SupremeAI({
  apiKey: process.env.SUPREME_API_KEY!,
  baseUrl: 'https://supremeai.services', // default
  timeoutMs: 300_000,                    // default: 5 minutes (agent runs can be long)
  fetch: customFetch,                    // optional: your own fetch (proxies, tests)
});
```

Cancel any call:

```ts
const controller = new AbortController();
setTimeout(() => controller.abort(), 5_000);
await supreme.chat({ messages, signal: controller.signal });
```

## Support

[support@supremeai.services](mailto:support@supremeai.services) · [supremeai.services](https://supremeai.services)

SUPREME AI Pvt. Ltd., Nepal.

## License

MIT. See [LICENSE](./LICENSE).
