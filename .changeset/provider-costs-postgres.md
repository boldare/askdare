---
'@boldare/askdare-postgres': minor
---

The admin store keeps what the model provider says it charged for each turn, and sums it by day, with the number of turns the sum may miss a part of. The admin part gets migration 4, which adds three columns to the daily turn rows, with no table rewrite and no backfill. **Run `npx askdare-postgres migrate` (or `migrate()`) before deploying:** until then this version can't write admin records; `doctor` reports a schema that is behind. Days recorded before have none and stay priced from your own prices.
