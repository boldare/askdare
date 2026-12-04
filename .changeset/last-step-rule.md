---
'@boldare/askdare': patch
---

A bot on its last step now answers when the visitor asks for a person or a form. With `handoff`, a form and a vector store, the last step allows only `file_search`, and current models searched the documents over and over until the output tokens ran out, so the visitor got no answer. That step's instructions now end with a rule: no function can be called now, write the answer, and say that the handover or the form can happen if the visitor asks again. Other steps keep their instructions as they were, for the prompt cache.
