---
'@boldare/askdare': minor
'@boldare/askdare-postgres': minor
---

Conversations can move from OpenAI's Conversations API into your own store and keep their visitors (ADR-0051).

- `importOnReturn({ from, to, index })` from `@boldare/askdare/next` wraps your store. A returning visitor's conversation is copied from OpenAI the first time it is read, under its `conv_…` ID, so resume and rating handles issued before the move keep working. A visitor's delete, or a sweep through the handler, deletes the conversation at both places, also while a copy of it is being made. When OpenAI can't be reached, a delete fails and can be repeated, a sweep leaves the original and logs its ID, and a copy made during a delete can stay until a sweep.
- `npx @boldare/askdare migrate conversations` copies conversations in bulk, from the admin store (`--from-admin-store`) or a list of IDs (`--ids`). Running it again resumes. It reads `ASKDARE_SOURCE_OPENAI_API_KEY` with `ASKDARE_SOURCE_OPENAI_BASE_URL`, else `OPENAI_API_KEY` with `OPENAI_BASE_URL`.
- `--delete-source` deletes the original conversations at OpenAI once each copy is complete. An original whose copy changed in the last 5 minutes waits for a later run, unless this run made the copy. OpenAI keeps their messages: anyone with a key of that project and a message's ID can still read them. askdare can't erase them.
- `ConversationStore` gets an optional `import(conversation)`, with the type `ImportedConversation`. The contract suite tests it when a store has it.
- `openaiConversations({ apiKey, baseURL })` reads conversations from another OpenAI project or address. With both, `OPENAI_ORG_ID`, `OPENAI_PROJECT_ID` and `OPENAI_CUSTOM_HEADERS` stay with your own project.
- `@boldare/askdare-postgres`: `postgresConversations()` implements `import` and lists imported conversations with `imported()`. Run `npx askdare-postgres migrate`: version 3 of the `conversations` schema adds a nullable `source_id` column and rewrites no rows. Until then the store works as before, and `doctor` reports the schema as behind.

Reasoning and files don't move, and sources lose their links without `index`. Conversations nobody has the ID of stay at OpenAI. See Own your data.
