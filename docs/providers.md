# Model providers

askdare runs on OpenAI. **No other provider is supported in a released version yet.** A second path, through [OpenRouter](https://openrouter.ai), is planned for 0.9. Its design is proposed in [ADR-0042](adr/0042-provider-profiles.md), and this page will hold the setup when it ships.

What is settled is how a provider gets on the list. The rules are public and the same for every provider, whoever asks.

## Verified models

None yet. "It speaks the Responses API" isn't enough: in our tests, one model leaked internal markers into its answers, and another endpoint hid every error behind HTTP 200. So we list single models on single providers, each with the date we tested it.

| Provider | Model | Tested on | Settings to copy |
| --- | --- | --- | --- |
| — | — | — | — |

## What a provider must pass

1. **Our own test run.** We run the probes in [`spikes/s6b-open-responses`](https://github.com/boldare/askdare/tree/main/spikes/s6b-open-responses) ourselves, against each model to be listed, and publish the numbers with their date. A provider's own results are welcome and tell us where to look, but they don't replace the run. A model passes when:
   - its stream has the events and usage the library reads, and every turn of a 20-turn conversation finishes
   - it calls several tools in one step, with valid arguments
   - it answers in text when no tool may be called, and never writes a tool call into the answer
   - it accepts its own earlier reasoning and tool calls back
   - `suggest_replies` works after the answer, before it, or is listed as off
2. **A public data processing agreement and list of sub-processors.** You need both to put a chatbot in front of people in the EU, and you should be able to read them before you sign up.
3. **An option that keeps no conversation content.** You can keep conversations in [your own store](own-your-data.md), so the provider must be able to answer without storing them. Short-lived abuse monitoring is acceptable when it is documented.
4. **Errors that can be told apart.** A bad key, no credits, an unknown model, a rate limit and a conversation that is too long must each be recognisable, so the visitor sees the right message and `doctor` names the cause.
5. **A live run before each release.** The listed models are tested again before a release that touches the provider path. A model that stops passing leaves the list.

Being listed says that these checks passed on that date. It isn't a promise about the provider's service, or a judgement of its contracts: check those against your own requirements ([Compliance](compliance.md#roles-and-the-dpa)).

## Suggest a provider

Open a [feature request](https://github.com/boldare/askdare/issues/new/choose) with the base URL, the models, links to the documents in points 2 and 3, and your own results of the probes if you ran them.
