---
'@boldare/askdare': patch
---

The admin console renders Markdown with `marked` 18.4.1 (from 18.3.0), which fixes how some lists, emphasis, autolinks and raw HTML parse. Its Markdown chunk, loaded on first use, may now be up to 15 KiB gzipped (from 14 KiB).
