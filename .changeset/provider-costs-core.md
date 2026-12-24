---
'@boldare/askdare': minor
---

Admin records keep what a model provider says it charged: `AdminTurnRecord.costUsd`, and `AdminDayRow.costUsd` for a day's row whose turns all reported it. Both are optional and absent on OpenAI. `adminStoreContract` tests them, so an admin store of your own needs to sum `costUsd` to pass it.
