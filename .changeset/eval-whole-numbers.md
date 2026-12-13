---
'@boldare/askdare': patch
---

`askdare eval`'s `facts` and `notSay` checks match a number only as a whole number. Before, they matched any substring, so a case expecting `€8` passed when the bot answered `€80` or `€8.50`, and `notSay: ["€7"]` failed on `€70`. Now a value that starts or ends with a digit doesn't match where the number in the answer goes on, with another digit or a decimal part. Text around numbers matches as before. A case that relied on the old behaviour, such as `€8` for an answer of `€8.00`, needs that form as an alternative, and it may fail in the next run and show as a regression against the baseline until you add it.
