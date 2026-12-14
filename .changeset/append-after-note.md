---
'@boldare/askdare': patch
---

On an item store (memory, Postgres), a turn no longer fails as "conversation busy" when a handoff or form note lands while the answer streams. `POST /handoff` and `POST /forms` append their note without waiting for the turn, so the turn's next append found the conversation at a newer version. The turn now reads what was appended since its last write and, when every item is a handoff or form note (or the form's values that follow one), keeps the note in its window and appends once more after it: history reads the visitor's message, the note, then the rest of the answer, with `handoff` and `forms` on the same answers as before. A visitor message or another turn's step in between still answers "conversation busy", and so does a note that lands right before the output of a call waiting for approval, where it would split the call from its output.
