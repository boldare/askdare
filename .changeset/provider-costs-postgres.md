---
'@boldare/askdare-postgres': minor
---

The admin store keeps what the model provider says it charged for each turn, and sums it by day (migration 4 of the admin part: run `npx askdare-postgres migrate`). Days recorded before have none and stay priced from your own prices.
