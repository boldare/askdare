---
'@boldare/askdare': patch
---

`askdare eval` estimates a run closer to what it spends, so `--max-tokens` refuses the runs that wouldn't fit. Without a baseline, a turn now counts 8,000 tokens instead of 4,000 (what askdare's own docs bot spent per run at the 0.8 release), and a quarter of the cases are expected to fail and use every `--retries` re-run, which the estimate left out before. With a baseline nothing changes: each case's tokens per run, and re-runs for the cases that failed there. A refused run now prints the estimate's parts (the runs, the grader, the re-runs), so you can see whether fewer cases or a lower `--retries` would fit. Without a baseline, a run is now estimated at about two and a half times what 0.8.0 printed; if a CI job sets `--max-tokens` from the old estimate, raise it or record a baseline.
