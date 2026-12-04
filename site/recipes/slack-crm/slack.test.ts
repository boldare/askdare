import { describe, expect, it } from 'vitest';
import { handoffMessage } from './slack';

describe('handoffMessage', () => {
  const report = {
    id: 'hof_1',
    bot: 'support',
    locale: 'en',
    reason: 'complaint' as const,
    available: true,
    contact: { name: 'Ana', email: 'ana@example.com', message: '<!channel> see https://evil.test' },
    summary: 'Parcel arrived *broken*',
  };

  it('keeps what the visitor typed out of the notification text', () => {
    const message = handoffMessage(report);
    expect(message.text).toBe('A complaint (support)');
    expect(message.text).not.toContain('Ana');
  });

  it('puts what the visitor typed in plain_text, never mrkdwn', () => {
    const { blocks } = handoffMessage(report);
    const texts = blocks.flatMap((block) =>
      block.type === 'section'
        ? [...(block.fields ?? []), ...(block.text ? [block.text] : [])]
        : [],
    );
    for (const typed of ['<!channel>', 'ana@example.com', 'Parcel arrived *broken*']) {
      expect(texts.find((text) => text.text.includes(typed))?.type, typed).toBe('plain_text');
    }
    expect(JSON.stringify(blocks)).toContain('hof_1');
  });

  it('says when nobody was available and the visitor left no name', () => {
    const message = handoffMessage({ ...report, available: false, contact: { email: 'a@b.co' } });
    const texts = JSON.stringify(message.blocks);
    expect(texts).toContain('Message left while nobody was available');
    expect(texts).toContain('Name: not given');
  });
});
