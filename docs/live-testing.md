# Live testing against the OpenAI API

Unit, integration and e2e tests never touch the network. Live checks (`pnpm smoke`, the spikes in `spikes/`) do, so they need a key. Set it up like this, once per developer.

## 1. A dedicated, capped OpenAI project

1. In the OpenAI dashboard, create a project only for this purpose, for example `askdare-dev`. Never use a project that production or other apps share.
2. In the project's **limits**:
   - set a small **monthly budget** (for example $5) with the **hard limit enforced**, and an email alert;
   - restrict **models** to the one you test with.
3. Create an API key **in that project**:
   - **Restricted** permissions: Responses, Conversations, Files and Vector stores set to write, Models set to read, everything else none.
   - If the dashboard doesn't offer one of these, use "All" for this project only. The hard limit and the model allowlist still cap the damage.

## 2. Put the key in a git-ignored file, not in the chat or your shell history

Copy the key in the browser, then run this in the repository root:

```bash
printf 'OPENAI_API_KEY=%s\nSMOKE_MODEL=%s\n' "$(pbpaste)" "gpt-6-luna" > .env.smoke.local && chmod 600 .env.smoke.local && pbcopy < /dev/null
```

- `.env.smoke.local` matches `.env.*` in `.gitignore`. `git check-ignore .env.smoke.local` must print the file name.
- `$(pbpaste)` keeps the key out of your shell history, and the last command clears the clipboard. On Linux, use `xclip -o` / `wl-paste` instead of `pbpaste`.
- `SMOKE_MODEL` must be a current model allowed in the project. Spike S1 sends an image and a PDF and asks for reasoning, so pick one that supports vision.
- **Never paste the key into an AI chat, an issue or a commit.**

Already set up `site/.env.local` or `examples/starter/.env.local` (from `.env.example`)? The smoke test reuses it when `.env.smoke.local` is absent, with `ASKDARE_MODEL` as the model, so the key lives in one file only.

The file search smoke tests run only with `SMOKE_VECTOR_STORE_ID` (or the starter's `KB_VECTOR_STORE_ID`): a store synced from `site/knowledge` with `pnpm --dir site kb:sync`. It is not deleted afterwards, so the next run reuses it. One of them checks that `handoff` and `show_form` are left out of `allowed_tools` on a turn's last step, which keeps `allowed_tools` only with a hosted tool such as file search.

## 3. Run

```bash
pnpm smoke                                                 # live test of the askdare OpenAI gateway
cd spikes/s1-openai && pnpm install --ignore-workspace && pnpm start   # spike S1
```

Both clean up what they create (conversations, files, vector stores).

### Against a regional endpoint

To check askdare against OpenAI's EU endpoint ([Regional OpenAI endpoints](deployment.md#regional-openai-endpoints)), use a key from a project created with EU data residency, capped like the one above, and a `SMOKE_MODEL` the region processes. Put both in `.env.smoke.local` as above, add the base URL, and run the conversation store contract and the gateway tests:

```bash
printf 'OPENAI_BASE_URL=https://eu.api.openai.com/v1\n' >> .env.smoke.local
```

```bash
ASKDARE_CONTRACT_OPENAI=1 pnpm smoke
```

A run makes a handful of short model calls and a few file and conversation requests, well under 1 USD. Record the date and the result in [Deployment](deployment.md#regional-openai-endpoints). Remove the line again before the next run against the global project.

### The S3 file store against AWS S3 and R2

Before a release that changes `@boldare/askdare-s3`, run its `fileStoreContract` against a real AWS S3 bucket and a real R2 bucket (CI runs it against MinIO only, with path-style URLs; this checks virtual-hosted ones and both providers' answers). It needs no OpenAI key.

1. A bucket on each, only for this, set up as in the [add-on's README](../packages/askdare-s3/README.md#set-up-the-bucket). Give the AWS key **exactly** the README's policy, for the prefix `askdare-smoke/`: the run then also checks that the policy is enough, such as a deleted file reading as "not found" rather than `AccessDenied`. An R2 token with Object Read & Write on that bucket only.
2. Add their values to `.env.smoke.local`, the same way as the OpenAI key (from the clipboard, not typed into the shell):

   ```bash
   SMOKE_S3_BUCKET=…
   SMOKE_S3_REGION=…
   SMOKE_S3_ACCESS_KEY_ID=…
   SMOKE_S3_SECRET_ACCESS_KEY=…
   SMOKE_R2_ENDPOINT=https://<account ID>.r2.cloudflarestorage.com
   SMOKE_R2_BUCKET=…
   SMOKE_R2_ACCESS_KEY_ID=…
   SMOKE_R2_SECRET_ACCESS_KEY=…
   ```

   A target whose variables are missing is skipped.
3. Run it after a build:

   ```bash
   pnpm build && pnpm smoke packages/askdare-s3
   ```

Each run writes and deletes a few files, the largest 4 MB, under `askdare-smoke/<random>/`; it costs fractions of a cent. Record the date and the result in the release pull request.

### The HubSpot handoff against a test account

Before a release that changes `@boldare/askdare-hubspot`, run its smoke test against a real HubSpot account. The unit tests use a fake, so only this run shows that HubSpot refuses a repeated `askdare_handoff_id` in the shape the add-on expects. It needs no OpenAI key.

1. A free **developer test account**, only for this. Create it from a HubSpot developer account. It has Enterprise features for 90 days, and it expires only after 90 days without API calls.
2. In it, create the ticket property `askdare_handoff_id` with unique values and a service key with the scopes, both as the [add-on's README](../packages/askdare-hubspot/README.md#set-up-hubspot) says. The test also reads the ticket back, so give the key `tickets`, or `crm.objects.tickets.read` next to `crm.objects.tickets.write`.
3. Add the key to `.env.smoke.local` from the clipboard, as with the OpenAI key, not typed into the shell:

   ```bash
   printf 'SMOKE_HUBSPOT_TOKEN=%s\n' "$(pbpaste)" >> .env.smoke.local && pbcopy < /dev/null
   ```

   `SMOKE_HUBSPOT_OWNER`, an owner's numeric ID, is optional. So is `SMOKE_HUBSPOT_LEGAL_BASIS`, one of the add-on's `legalBasis` values, which the test needs when the account's data privacy settings are on (the default in the EU): without it the ticket has no contact and the test fails. Without the token, the test is skipped.
4. Run it:

   ```bash
   pnpm smoke packages/askdare-hubspot
   ```

Each run creates one contact (`askdare-smoke-<random>@example.com`) and one ticket, sends the same handoff twice, reads the ticket back by its handoff ID, and deletes both. By default, HubSpot also creates a company for `example.com` from the contact's domain. The test doesn't delete it. Record the date and the result in the pull request.

### The Zendesk handoff against a trial account

Before a release that changes `@boldare/askdare-zendesk`, run its smoke test against a real Zendesk. The unit tests use a fake API written from Zendesk's docs. This run checks the real answers and settles what the docs leave open. It needs no OpenAI key.

1. **A trial.** Start a Zendesk Suite trial (14 days, OAuth works on it). Never use a production account.
2. **An OAuth client,** created as in the [add-on's README](../packages/askdare-zendesk/README.md#create-the-oauth-client), by a dedicated agent. Kind Confidential. Allow `tickets:write` for the transport, and `tickets:read` and `users:read` for the test, which reads the tickets back with its own token. Optionally note a group's ID.
3. **The variables** in `.env.smoke.local`, the same way as the OpenAI key (from the clipboard, not typed into the shell):

   ```bash
   SMOKE_ZENDESK_SUBDOMAIN=…        # acme for acme.zendesk.com
   SMOKE_ZENDESK_CLIENT_ID=…
   SMOKE_ZENDESK_CLIENT_SECRET=…
   SMOKE_ZENDESK_GROUP_ID=…         # optional
   ```

   Without the first three, the test is skipped. Without the group's ID, it doesn't check the group, since Zendesk then puts the ticket in the account's default group.
4. **Run it:**

   ```bash
   pnpm smoke packages/askdare-zendesk
   ```

A run sends one report with a transcript twice, with a new requester under `example.com`, and one report without a contact. It then reads the tickets back by `external_id` and checks one ticket per handoff, the requester, the tags, the group when it is set and a private first comment. Both notes hold a Markdown link and image from the visitor. It checks that the note with a requester doesn't render them, and prints whether the note without one did: record that line. It also checks that a token's `expires_in` is in seconds (1790 to 1800 for 1800), and prints how long a cold handoff took. The run leaves two tickets and one end user in the trial. If the new requester fails with a `403`, `tickets:write` alone can't create users: record that. Record the date and the result in the pull request.

## 4. Afterwards

- Revoke or rotate the key when you no longer need it, and the S3, R2 and HubSpot keys too.
- Delete the Zendesk test client (Admin Center, Apps and integrations, APIs, OAuth clients).
- Check the project's usage page. A full S1 run uses a few tens of thousands of tokens.
