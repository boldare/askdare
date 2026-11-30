---
'@boldare/askdare': patch
---

Attachments reserve what the model really reads. Images are now sent with detail `high`, which caps them at 2,500 patches, and reserve 3,100 tokens instead of 1,500: with `auto`, the newest models read an image at full size, so a photo from the widget cost 3,687 tokens and a large image from an API client over 14,000. PDF pages reserve 4,000 tokens instead of 2,000, since a Letter or A4 page with a picture costs up to 3,841 on GPT-5.6 and later. To keep the longest PDF within the default `dailyTokensPerIp`, the default `attachments.maxPdfPages` is now 40 instead of 50. In a conversation kept in an item store, such as `postgresConversations()`, the first turn after the upgrade reads a history with images uncached once, since they are now sent differently. Measured on 2026-11-30; see [what a file costs](https://github.com/boldare/askdare/blob/main/docs/attachments.md#what-a-file-costs).
