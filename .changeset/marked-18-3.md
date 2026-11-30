---
'@boldare/askdare': patch
---

Answers render Markdown faster and more correctly: the bundled `marked` is updated to 18.3.0. It removes two cases where lexing took quadratic time, both reachable from model output while it streams (many adjacent inline links, and a long run of characters before `@` in a GFM autolink), and fixes indented code after a list paragraph, tabs after a closing code fence and entities in image alt text. `@boldare/askdare/react` grows by about 0.7 KB gzipped and stays within its budget.
