---
'@boldare/askdare': patch
---

A bot with a vector store (`knowledge: { vectorStoreId }`) shows sources again for an answer it wrote after calling another tool (one of yours or an MCP tool) following its search. OpenAI marks the cited documents only when the answer comes from the same model call as the search, so such answers came with no sources. askdare now lists the documents the message's searches returned, live and in history with either conversation store, and doesn't count them as cited in `askdare eval`. An answer whose own model call searched and cited nothing still shows none.
