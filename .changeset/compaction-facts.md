---
'@boldare/askdare': patch
---

Fixed: a conversation compacted with `limits.compactAt` often forgot what the visitor had said about themselves, such as their name or order number, most of all with a bot told to answer briefly. The compaction request now says what the summary must keep, for about 90 more input tokens per compaction. The summary is still the model's, so a detail can still get lost, and conversations compacted before the update keep their old summary.
