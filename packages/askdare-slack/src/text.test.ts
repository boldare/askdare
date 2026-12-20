import { describe, expect, it } from 'vitest';
import { escapeForSlack, fromSlack, slackText } from './text';

describe('into Slack', () => {
  it('escapes &, < and > only, which makes mentions and links inert', () => {
    expect(escapeForSlack('<!channel> <@U0123> <https://evil.example|bank> & more')).toBe(
      '&lt;!channel&gt; &lt;@U0123&gt; &lt;https://evil.example|bank&gt; &amp; more',
    );
    expect(escapeForSlack('*bold* _it_ `code` "q" \'a\' é 😀')).toBe(
      '*bold* _it_ `code` "q" \'a\' é 😀',
    );
    // An entity typed by the visitor stays as typed.
    expect(escapeForSlack('&lt;')).toBe('&amp;lt;');
  });

  it('cuts at 4,000 characters after escaping, never inside an entity or a character', () => {
    expect(slackText('a'.repeat(4000))).toBe('a'.repeat(4000));
    const cut = slackText('a'.repeat(4001));
    expect(cut).toHaveLength(4000);
    expect(cut.endsWith('…')).toBe(true);

    const entities = slackText(`${'a'.repeat(3996)}<<<<`);
    expect(entities.length).toBeLessThanOrEqual(4000);
    expect(entities).toBe(`${'a'.repeat(3996)}…`);

    const emoji = slackText(`${'a'.repeat(3998)}😀😀`);
    expect(emoji.length).toBeLessThanOrEqual(4000);
    expect(emoji).toBe(`${'a'.repeat(3998)}…`);
    expect(slackText('abcdef', 4)).toBe('abc…');
  });
});

describe('out of Slack', () => {
  it('turns links into Markdown links, for http(s) and mailto only', () => {
    expect(fromSlack('See <https://example.com/a?b=1&amp;c=2|our docs>.')).toBe(
      'See [our docs](https://example.com/a?b=1&c=2).',
    );
    expect(fromSlack('<https://example.com/x>')).toBe('https://example.com/x');
    expect(fromSlack('<mailto:help@example.com|help@example.com>')).toBe(
      '[help@example.com](mailto:help@example.com)',
    );
    expect(fromSlack('<javascript:alert(1)|click>')).toBe('click');
    expect(fromSlack('<slack://open|Open Slack>')).toBe('Open Slack');
  });

  it("keeps a label's brackets and an address's parentheses from ending the link early", () => {
    expect(fromSlack('<https://example.com/a_(b)|x] (y)>')).toBe(
      '[x\\] (y)](https://example.com/a_%28b%29)',
    );
    expect(fromSlack('<mailto:a@example.com\\|mail>')).toBe('[mail](mailto:a@example.com%5C)');
    expect(fromSlack('<https://example.com|a\n[b]\\>')).toBe(
      '[a \\[b\\]\\\\](https://example.com/)',
    );
  });

  it('turns mentions into plain text', () => {
    expect(fromSlack('<@U0123ABC> and <@U0456|anna>')).toBe('@someone and @anna');
    expect(fromSlack('in <#C0123|general> or <#C0456>')).toBe('in #general or #channel');
    expect(fromSlack('<!here> <!channel> <!everyone>')).toBe('@here @channel @everyone');
    expect(fromSlack('<!subteam^S0123|@support> <!subteam^S0456>')).toBe('@support @group');
    expect(fromSlack('On <!date^1392734382^{date}|Feb 18th, 2014>')).toBe('On Feb 18th, 2014');
    expect(fromSlack('<!unknown>')).toBeUndefined();
  });

  it("decodes Slack's three entities once, and leaves the rest to the chat's sanitizer", () => {
    expect(fromSlack('a &lt; b &amp;&amp; c &gt; d')).toBe('a < b && c > d');
    // A person who typed `&lt;` literally: Slack sent `&amp;lt;`.
    expect(fromSlack('&amp;lt;')).toBe('&lt;');
    expect(fromSlack('&lt;img src=x onerror=alert(1)&gt;')).toBe('<img src=x onerror=alert(1)>');
    expect(fromSlack('&quot;')).toBe('&quot;');
  });

  it('cuts at 4,000 code units and drops empty text', () => {
    expect(fromSlack('a'.repeat(5000))).toHaveLength(4000);
    expect(fromSlack(`${'a'.repeat(3999)}😀`)).toHaveLength(3999);
    expect(fromSlack('   ')).toBeUndefined();
    expect(fromSlack(undefined)).toBeUndefined();
    expect(fromSlack(42)).toBeUndefined();
  });
});
