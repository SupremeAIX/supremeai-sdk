# Contributing

Thanks for helping improve the SUPREME AI SDK.

## Report a problem

Open an [issue](https://github.com/SupremeAIX/supremeai-sdk/issues) with:

- what you did (a short code example),
- what you expected,
- what happened instead (the full error message),
- your SDK version and Node.js version.

Never paste your API key in an issue. If you find a security problem, email
[support@supremeai.services](mailto:support@supremeai.services) instead of
opening a public issue.

## Suggest a change

1. Fork the repo and create a branch.
2. `npm install`, then make your change.
3. `npm test` and `npm run typecheck` must pass. Add a test for new behaviour.
4. Open a pull request explaining what changed and why.

Tests never call the real API: they use a fake `fetch`, so they are free and
need no key.
