---
'@boldare/askdare': patch
---

`@boldare/askdare/react` is smaller, with the same behavior: about 1.2 KB less gzipped for the whole entry and 550 bytes less for a page that uses only `Root` and `useChat`. The chat checks what the server sends with smaller code, and the bundled Markdown lexer leaves out marked's rules that askdare never turns on (pedantic, line breaks, and the non-GFM rules that GFM replaces).
