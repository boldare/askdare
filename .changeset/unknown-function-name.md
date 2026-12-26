---
'@boldare/askdare': patch
---

A function name the model made up no longer reaches the chat or your reports. `tool.status` and `onUsage` show `unknown` in its place, since such a name is the model's own text and no output check has read it. The model is still told which function doesn't exist.
