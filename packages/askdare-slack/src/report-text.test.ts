import type { ChatHandoffReport } from '@boldare/askdare/next';
import { describe, expect, it } from 'vitest';
import { reportText } from './report-text';

// The request's text for a message left after a live chat nobody joined (ADR-0056, decision 4).

const report: ChatHandoffReport = {
  id: `ho_${'b'.repeat(32)}`,
  bot: 'support',
  version: 'default',
  locale: 'en',
  createdAt: Date.UTC(2026, 11, 29, 10),
  trigger: 'visitor',
  reason: 'visitor_asked',
  visitor: 'v_abc',
  conversationId: 'conv_secret_1',
  available: false,
  contact: { email: 'anna@example.com' },
};

describe('reportText after a missed chat', () => {
  it("says what happened and names the missed chat's handoff ID after the message's own", () => {
    const missedId = `ho_${'a'.repeat(32)}`;
    const lines = reportText({ ...report, missedId }, false).split('\n');
    expect(lines[0]).toBe('A visitor left a message after a live chat nobody joined.');
    const at = lines.indexOf(`Handoff ID: ${report.id}`);
    expect(at).toBeGreaterThan(0);
    expect(lines[at + 1]).toBe(`Handoff ID of the missed chat: ${missedId}`);
  });

  it('leaves every other report as it was', () => {
    const plain = reportText(report, false);
    expect(plain.split('\n')[0]).toBe('A visitor left a message while nobody was available.');
    expect(plain).not.toContain('missed chat');
    expect(reportText({ ...report, available: true }, true).split('\n')[0]).toBe(
      'A visitor wants to chat with a person.',
    );
    expect(reportText({ ...report, missedId: undefined }, false)).toBe(plain);
  });
});
