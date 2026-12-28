// Runs with React aliased to Preact 11, as the iframe app is built (vitest.config.ts).
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it } from 'vitest';
import { createChatStore } from '../chat/store';
import { heldStream, offeringAnswers } from '../chat/testing/answers';
import { fakeServer, testClient, testConfig } from '../chat/testing/fake-server';
import { ChatProvider } from './context';
import { DefaultPanel } from './skin';

const settled = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

async function until(check: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    if (check()) return;
    await settled();
  }
  throw new Error('The page never matched.');
}

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

/** A chat whose first answer is an echo and whose second the test feeds, after a field of the page. */
async function chat() {
  const held = heldStream();
  const echoes = offeringAnswers([undefined]);
  let first = true;
  const server = fakeServer({
    answer: (text) => {
      if (!first) return held.response;
      first = false;
      return echoes(text);
    },
  });
  const store = createChatStore(testConfig({ handoff: true }), { client: testClient(server) });
  const page = document.createElement('input');
  const container = document.createElement('div');
  document.body.append(page, container);
  const root = createRoot(container);
  root.render(
    <ChatProvider store={store}>
      <DefaultPanel />
    </ChatProvider>,
  );
  store.start();
  cleanups.push(() => {
    store.stop();
    root.unmount();
    page.remove();
    container.remove();
  });
  const talk = () => container.querySelector<HTMLElement>('[data-ask-part="handoff"]');
  await until(() => store.getSnapshot().phase === 'ready');
  await store.actions.send('One');
  await until(() => talk() !== null);
  // The second answer starts, and nobody is offered before it ends.
  const sending = store.actions.send('Two');
  held.push(
    { type: 'message.start', messageId: 'held' },
    { type: 'text.delta', messageId: 'held', delta: 'Let me check.' },
  );
  await until(() => container.textContent?.includes('Let me check.') ?? false);
  return {
    talk,
    page,
    field: container.querySelector('[data-ask-part="input"]'),
    offerNobody: async () => {
      held.push({ type: 'handoff.offer', messageId: 'held', offered: false });
      await until(() => talk() === null);
    },
    finish: async () => {
      held.push({ type: 'message.end', messageId: 'held', reason: 'completed' });
      held.end();
      await sending;
    },
  };
}

describe('HandoffButton under Preact', () => {
  it('hands focus to the message field when the focused button goes', async () => {
    const { talk, field, offerNobody, finish } = await chat();
    talk()?.focus();
    expect(document.activeElement).toBe(talk());
    await offerNobody();
    expect(document.activeElement).toBe(field);
    await finish();
  });

  it('leaves focus alone when the button that goes had none', async () => {
    const { page, offerNobody, finish } = await chat();
    page.focus();
    await offerNobody();
    expect(document.activeElement).toBe(page);
    await finish();
  });
});
