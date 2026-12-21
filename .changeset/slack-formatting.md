---
'@boldare/askdare-slack': patch
---

Replies from Slack keep their formatting, and a ✅ on any message of the thread ends the chat.

- A person's reply is translated from Slack's `mrkdwn` to the Markdown the chat renders: `*bold*`, `_italic_`, `~strike~`, inline code and code blocks, `>` quotes, `•` and `1.` lists, and line breaks. Before, `*bold*` showed as italic. Everything else that Markdown or HTML would read is escaped, so it shows as typed. The visitor's messages still reach Slack as typed, with `mrkdwn: false`.
- A ✅ on the request, the instructions, a visitor's message or a team reply ends the chat, under the same checks as before. For a message whose thread the instance doesn't know, the adapter reads it once with `conversations.replies`, which needs no new scope (`channels:history` or `groups:history`). The instructions in the thread say so.
