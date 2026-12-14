---
'@boldare/askdare': patch
---

`@boldare/askdare/react` is smaller, with the same behavior: about 640 bytes less gzipped for the whole entry and 230 bytes less for a page that uses only `Root` and `useChat`. The bundled Markdown lexer has the options askdare lexes with built in, so marked's code for options askdare never sets is left out, and the chat reads what the server sends with less code.
