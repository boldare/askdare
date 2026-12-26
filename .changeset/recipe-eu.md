---
'@boldare/askdare': patch
---

A new guide, [Keeping chat data in the EU](https://github.com/boldare/askdare/blob/main/docs/recipe-eu.md), for sites that must keep chat data in the EU: the setup, what each part and model route covers, what was tested and when, and what still leaves the region. The docs of `openRouter()`'s `baseURL` now say that its EU address sends requests to providers in Europe, the UK and Switzerland included. [Regional OpenAI endpoints](https://github.com/boldare/askdare/blob/main/docs/deployment.md#regional-openai-endpoints) follows OpenAI's page as read on 2026-12-26: files and vector stores are stored in Europe but not processed there.
