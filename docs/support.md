# Support

What askdare is tested with and promises to keep working. The reasoning is in [ADR-0006](adr/0006-support-matrix-and-versioning.md).

## Your app

| | Supported | Not supported |
| --- | --- | --- |
| Node.js | 22, 24 and 26 | 20 and older |
| Next.js | 16.x with the App Router, on the Node.js runtime; Turbopack and `next build --webpack` | Pages Router, Edge runtime, static export |
| React | 19 (only for `@boldare/askdare/react`, an optional peer) | 18 |
| OpenTelemetry | `@opentelemetry/api` 1.3 or later, for `@boldare/askdare-otel` | |
| zod | 4.1 or later | 3 |
| Model provider | OpenAI, or [OpenRouter](providers.md) for the models listed there, with a conversation store of your own | Other endpoints |
| AI SDK | `ai` 7.1 or later within 7, for `@boldare/askdare-ai-sdk` | 6 and older |
| AG-UI | `@ag-ui/client` 1.0.5 or later within 1, with `rxjs` 7.8.1 or later within 7 (the `rxjs` that `@ag-ui/client` pins keeps one copy), for `@boldare/askdare-ag-ui` | 0.x |
| TypeScript | 5.9, 6.0 and 7.0 | |
| Hosting | Vercel and Heroku | Other hosts that run `next start` should work, but aren't tested |

## Visitors' browsers

The current and previous major versions of Chrome, Edge, Firefox and Safari, on desktop and mobile, at least:

| Browser | Version |
| --- | --- |
| Chrome, Edge | 111 |
| Firefox | 121 |
| Safari (macOS and iOS) | 16.4 |

Older browsers may show the chat with a plainer look or not at all. Dictation also needs a microphone and `MediaRecorder`, which all of these have.

Every release is tested automatically in Chromium, Firefox and WebKit, and on two phones: Chromium on an Android viewport and WebKit on an iPhone viewport (the engine of Safari on iOS). The tests cover embedding, the page API and accessibility (axe with the WCAG 2.2 AA rules; see [Accessibility](accessibility.md)). Releases don't wait on manual checks: real iOS devices, dictation in Safari and screen readers aren't tested by hand.

## What a visitor downloads

| | Gzipped | Budget |
| --- | --- | --- |
| The loader (`widget.js`), on every page | about 5.4 KB, plus the bot's launcher look | 5.5 KB |
| The chat itself, when the visitor opens it | about 48 KB, plus 7 KB of styles | 51 KB and 9 KB |
| `@boldare/askdare/react` in your app's bundle, without React itself | about 38 KB; about 14 KB with only `Root` and the hooks | 39 KB and 15 KB |
| One theme's fonts, from your app | up to 82 KB | 82 KB |

The build fails when one of these grows past its budget.

## How we keep it working

- **Every change:** lint, types, unit and browser tests, the package checks (publint, are-the-types-wrong), the size budgets, and a snapshot of the published types. A change to the public API has to update the snapshot on purpose and come with a changeset.
- **Every night:** the same against `next@canary`, the newest `openai` SDK, the newest `ai` and the newest `@ag-ui/client`, so a breaking release shows up before it reaches you.
- **Every day:** a live test against the real OpenAI API with a cheap model: text, a tool call, file search and an image. It catches retired models and API changes.

## Versions

askdare is in 0.x. Minor releases may break things; patch releases never do. A removal is announced by a deprecation warning one minor release earlier, and every release lists its changes.
