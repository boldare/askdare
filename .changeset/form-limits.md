---
'@boldare/askdare': minor
---

Form submission limits are now settings of the bot: `limits.formsPerVisitorPerMinute`, `formsPerIpPerMinute`, `formsPerVisitorPerDay` and `formsPerIpPerDay`, with the same defaults as before (5 a minute and 20 a day, per visitor and per IP). A site whose visitors share an address, such as an office or a school, or a test suite that sends from one machine, can raise the per-IP ones.
