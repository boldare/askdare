---
'@boldare/askdare': patch
---

Fixed: for bots that take one turn at a time per conversation (output checks, approval tools and live chat), the hold on the conversation could run out while an answer was still being written, so a second message sent then ran beside it. A turn is now held for its whole deadline. If the server dies during an answer, the visitor can write again after 6 minutes at most by default (twice `limits.turnTimeoutMs` plus a minute), instead of 3.
