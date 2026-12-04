---
'@boldare/askdare': minor
---

The admin records now count web searches, so the dashboard can price them. `AdminTurnRecord` has `webSearchCalls`, the count `onUsage` already reports, set only when the turn searched; `AdminDayRow` sums it per day, bot, prompt version and model. `memoryAdminStore()` keeps it, and `adminStoreContract` checks that a store sums it and reads a turn without it as 0.

If you wrote your own `AdminStore`, add `webSearchCalls` to your daily turn rows (absent reads as 0, so rows from before need no backfill), and run the contract again. Nothing changes for apps that use the stores askdare ships.
