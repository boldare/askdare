---
'@boldare/askdare-postgres': minor
---

**Upgrading: run `npx askdare-postgres migrate` before you deploy this version,** also when you use none of what is new. It adds migrations 5 to 7 of `admin` and 3 of `conversations`. They only add tables and columns, so the version you run now keeps working while they run.

With `postgresAdminStore()` on a schema that isn't migrated:

- **Deleting a conversation and `sweep()` fail,** a visitor's own delete included, and the conversation stays until the delete is repeated (migration 5).
- **Turns aren't recorded, and the dashboard can't be read** (migration 6). The chat itself goes on.
- Live chat settings can't be read or saved in the console, so the code's values apply (migration 7).

With `postgresConversations()`, only `import` and `imported()` need migration 3. `askdare doctor` reports a schema that is behind.
