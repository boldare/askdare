---
'@boldare/askdare': minor
---

During a web search the widget now says "Searching the web…" in the visitor's language, instead of "Using web_search…", the generic tool status with the tool's internal name. The text is the new `status.webSearch` key, in English, Polish and the five built-in locales (`cs`, `de`, `es`, `fr`, `it`); override it with `widget.texts` like any other. Other tools still show `status.tool`.
