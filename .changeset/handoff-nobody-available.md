---
'@boldare/askdare': minor
'@boldare/askdare-ai-sdk': patch
'@boldare/askdare-ag-ui': patch
---

The site decides what happens while nobody is available. `handoff.unavailable` in `defineBot` has four options. Without it, one thing changes, and only for a bot with forms: the button while its form is open (below).

- `hide`: `false` (default), `true` or `'button'`. While nobody is available, the server tells the chat in each answer that no person is offered, in a new `handoff.offer` event and in the history. With `true`, an answer whose check found nobody before its first model call also takes the `handoff` tool from the model, and tells it why. While that check is still running, the tool stays, and a call takes the usual steps of a handoff. With `'button'`, it keeps the tool. `true` loses messages from visitors who would have written, so prefer a form.
- `form`: another of the bot's forms for a message left while nobody is available, or `false` for none. Default: `handoff.form`.
- `message`: your words in place of the default text or the form's title. Plain text up to 500 characters, as one string, one per language, or a function that gets what `available` gets.
- `link`: `{ url, label }`, or a function that returns one. `https:`, `mailto:` and `tel:` only.

```ts
handoff: {
  form: 'contact',
  available: isOfficeHours,
  unavailable: {
    form: 'message',
    message: { en: 'We answer on weekdays from 9:00.', pl: 'Odpowiadamy w dni robocze od 9:00.' },
    link: { url: 'https://example.com/book', label: { en: 'Book a call', pl: 'Umów rozmowę' } },
  },
}
```

It needs `handoff.available`. The words are stored in the conversation with the outcome, and the history carries them. Don't put personal data in them. A function that throws, runs past `available`'s two seconds or returns something invalid is reported to `onError` by its name only, and the visitor gets the default text or no link. `askdare doctor` warns when the form for a message has no required email or phone field.

**For every bot with forms,** pressing "Talk to a person" while the handoff's form is still open and unsent answers with that form, while the conversation's handoff count lasts. That is 30 days from the first time the server read or took the count, so it can end before 30 days have passed since the form was shown. It sends no request and takes no limit. Before, it said "You've already asked for a person".

The protocol adds, in version 1, the `handoff.offer` event, `handoff.offered` in the history, `message` and `link` beside a handoff's state, and an optional `locale` in `POST /handoff`. Older clients ignore them. The AI SDK transport and the AG-UI agent don't carry them, and their parts and events are unchanged.

New types: `HandoffUnavailable` and `HandoffLink`.
