---
'@boldare/askdare': minor
---

Admin records keep what a model provider says it charged: `AdminTurnRecord.costUsd`, with `costPartial` when a model call of the turn may have been billed without saying so, and `AdminDayRow.costUsd`, their sum, with `costUncoveredTurns`, the number of turns it may miss a part of. All are optional and absent on OpenAI. `adminStoreContract` tests them, so an admin store of your own needs to keep both to pass it, and to treat an amount below 0 or above 1,000,000 as absent.
