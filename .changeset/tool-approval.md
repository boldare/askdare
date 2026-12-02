---
"@boldare/askdare": minor
---

A tool can wait for the visitor's approval before it runs. Give it `approval: { summary: (input) => '…' }` in `defineTool` or `httpTool`, and the chat shows the summary under the answer with **Approve** and **Decline**; the tool runs only after Approve, with the arguments the server stored when the model made the call. A decline, or a message written instead, tells the model the call wasn't approved, and it answers again. A card is valid for 10 minutes, and an answer shows one at most. See "Approving a call" in the tools docs.

- `httpTool` takes the same `approval`; a method other than `GET` needs `{ summary }` or `false`, and is refused at startup with neither. The type of `approval` is exported as `ToolApproval` from `@boldare/askdare`.
- React: the `ToolApproval` primitive (parts `tool-approval`, `approve`, `decline`, with `data-state`), shown in the default look and the script-tag widget, `ChatMessage.approval`, `actions.approve(handle, approve)`, and the texts `approval.approve`, `approval.decline`, `approval.approved`, `approval.declined`, `approval.expired` and `error.approvalAnswered` in every built-in language.
- Protocol, additive in version 1: the `tool.approval` event, `approval` in the body of `POST /messages`, and `approval` on answers in `POST /history`. Older clients ignore them.
- `askdare eval` ends a turn at the card without approving it, and its `tools` check counts the requested call.
