// Records the streams the mock OpenAI produces into streams/, for the adapters' tests (ADR-0043,
// decision 7). Needs e2e/servers/mock-openai.mjs and `next start` of the site running as
// playwright.config.ts starts them, on a fresh mock. Not part of `pnpm check`.
//   node packages/askdare-client/scripts/record-streams.mjs [chat route URL]
// Tokens and handles become stable placeholders (resume-1, approval-1, form-1, feedback-1), so no
// token is ever committed.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

const BASE = process.argv[2] ?? 'http://localhost:3100/api/chat';
const BOT = 'support';
const STREAMS = join(import.meta.dirname, '..', 'streams');

/** One conversation: its session, and the resume token its answers hand back. */
async function conversation() {
  const response = await fetch(`${BASE}/session`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ botId: BOT }),
  });
  if (!response.ok) throw new Error(`POST /session answered ${response.status}`);
  const { accessToken } = await response.json();
  let resumeToken;
  return {
    /** Posts one message, and resolves to the raw SSE body and the events in it. */
    async send(fields) {
      const reply = await fetch(`${BASE}/messages`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${accessToken}` },
        body: JSON.stringify({
          botId: BOT,
          locale: 'en',
          text: '',
          ...(resumeToken ? { resumeToken } : {}),
          ...fields,
        }),
      });
      if (!reply.ok) throw new Error(`POST /messages answered ${reply.status}`);
      const body = await reply.text();
      const events = frames(body)
        .filter((frame) => !frame.comment)
        .map((frame) => frame.data);
      resumeToken =
        events.findLast((event) => event.type === 'message.end')?.resumeToken ??
        events.find((event) => event.type === 'conversation.created')?.resumeToken ??
        resumeToken;
      return { body, events };
    },
  };
}

/** The frames of an SSE body: comments as text, events with their id and data. */
function frames(body) {
  return body
    .split('\n\n')
    .filter((block) => block.trim() !== '')
    .map((block) => {
      if (block.startsWith(':')) return { comment: block };
      const fields = Object.fromEntries(
        block
          .split('\n')
          .map((line) => [line.slice(0, line.indexOf(':')), line.slice(line.indexOf(':') + 2)]),
      );
      return { id: fields.id, event: fields.event, data: JSON.parse(fields.data) };
    });
}

/** The body with each token and handle replaced by a numbered placeholder, the same one each time. */
function stable(body) {
  const names = new Map();
  const placeholder = (kind, value) => {
    const key = `${kind}:${value}`;
    if (!names.has(key)) {
      const count = [...names.keys()].filter((name) => name.startsWith(`${kind}:`)).length;
      names.set(key, `${kind}-${count + 1}`);
    }
    return names.get(key);
  };
  return frames(body)
    .filter((frame) => !frame.comment || frame.comment === ': ok')
    .map((frame) => {
      if (frame.comment) return `${frame.comment}\n\n`;
      const data = { ...frame.data };
      if (data.messageId) data.messageId = placeholder('msg', data.messageId);
      if (data.resumeToken) data.resumeToken = placeholder('resume', data.resumeToken);
      if (data.type === 'tool.approval') data.handle = placeholder('approval', data.handle);
      if (data.type === 'form') data.handle = placeholder('form', data.handle);
      if (data.feedback)
        data.feedback = { ...data.feedback, handle: placeholder('feedback', data.feedback.handle) };
      return `id: ${frame.id}\nevent: ${frame.event}\ndata: ${JSON.stringify(data)}\n\n`;
    })
    .join('');
}

const write = (name, body) => {
  writeFileSync(join(STREAMS, `${name}.sse`), stable(body));
  console.log(`streams/${name}.sse`);
};

const single = async (name, text) =>
  write(name, (await (await conversation()).send({ text })).body);

await single('text', 'Hello from the recorder');
await single('citations', 'Where are your prices? [cite]');
await single('tool-card', 'What time is it in Warsaw? [card]');
await single('replies', 'What can you do? [options]');
await single('handoff', 'I want to talk to someone [handoff]');
await single('form', 'I would like an offer [form]');

for (const [name, approve] of [
  ['approval-approved', true],
  ['approval-declined', false],
]) {
  const chat = await conversation();
  const card = await chat.send({ text: 'Book us a call on Tuesday at 10:00 [book]' });
  if (approve) write('approval', card.body);
  const { handle } = card.events.find((event) => event.type === 'tool.approval');
  write(name, (await chat.send({ approval: { handle, approve } })).body);
}
