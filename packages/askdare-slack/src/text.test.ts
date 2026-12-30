import { Lexer, type Token } from 'marked';
import { describe, expect, it } from 'vitest';
import {
  CONSOLE_LABEL,
  consoleMessage,
  escapeForSlack,
  fromSlack,
  MAX_LIVE_TEXT,
  slackText,
  visitorMessage,
} from './text';

/**
 * The Markdown as the chat renders it, in short HTML: lexed with marked as core's renderer does
 * (`gfm`), with the elements it makes. Raw HTML, which the renderer drops, shows as `<!html>`, and
 * text that still holds a character reference, which it would decode, as `<!entity>`: neither may
 * appear.
 */
function rendered(markdown: string | undefined): string {
  const inline = (tokens: readonly Token[] | undefined): string => (tokens ?? []).map(one).join('');
  const one = (token: Token): string => {
    switch (token.type) {
      case 'text':
        if ('tokens' in token && token.tokens) return inline(token.tokens);
        return /&(#\d+|#x[\da-f]+|[a-z][a-z\d]*);/i.test(token.text) ? '<!entity>' : token.text;
      case 'escape':
        return token.text;
      case 'paragraph':
        return `<p>${inline(token.tokens)}</p>`;
      case 'strong':
      case 'em':
      case 'del':
      case 'blockquote':
        return `<${token.type}>${inline(token.tokens)}</${token.type}>`;
      case 'codespan':
        return `<code>${token.text}</code>`;
      case 'code':
        return `<pre>${token.text}</pre>`;
      case 'br':
        return '<br>';
      case 'link':
        return `<a href="${token.href}">${inline(token.tokens)}</a>`;
      case 'list': {
        const items = token.items.map(
          (item: Token & { tokens: Token[] }) => `<li>${inline(item.tokens)}</li>`,
        );
        const tag = token.ordered ? `ol start="${token.start}"` : 'ul';
        return `<${tag}>${items.join('')}</${token.ordered ? 'ol' : 'ul'}>`;
      }
      case 'space':
        return '';
      default:
        return `<!${token.type}>`;
    }
  };
  return markdown === undefined ? '' : inline(Lexer.lex(markdown, { gfm: true }));
}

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

describe('into Slack: labelled quotes', () => {
  /** The label's elements and the quote's, as the block holds them. */
  const partsOf = (blocks: readonly unknown[]) => {
    const [block] = blocks as { elements: { type: string; elements: unknown[] }[] }[];
    return block?.elements.map((element) => [element.type, element.elements]);
  };

  it("posts the visitor's message as before", () => {
    expect(visitorMessage('hi <!here>\n& bye')).toEqual({
      text: 'Visitor: hi &lt;!here&gt; &amp; bye',
      blocks: [
        {
          type: 'rich_text',
          elements: [
            {
              type: 'rich_text_section',
              elements: [{ type: 'text', text: 'Visitor', style: { bold: true } }],
            },
            {
              type: 'rich_text_quote',
              elements: [
                { type: 'text', text: 'hi <', style: { unlink: true } },
                { type: 'text', text: '!here>\n& bye', style: { unlink: true } },
              ],
            },
          ],
        },
      ],
    });
  });

  it("labels a console reply as the console's, with the name in bold", () => {
    const { text, blocks } = consoleMessage('*Hi*\n_there_', 'Anna <@U0BOSS>');
    expect(text).toBe(`${CONSOLE_LABEL}, by Anna &lt;@U0BOSS&gt;: *Hi* _there_`);
    expect(partsOf(blocks)).toEqual([
      [
        'rich_text_section',
        [
          { type: 'text', text: `${CONSOLE_LABEL}, by Anna <`, style: { bold: true } },
          { type: 'text', text: '@U0BOSS>', style: { bold: true } },
        ],
      ],
      ['rich_text_quote', [{ type: 'text', text: '*Hi*\n_there_', style: { unlink: true } }]],
    ]);
    expect(consoleMessage('Hi').text).toBe(`${CONSOLE_LABEL}: Hi`);
  });

  it('keeps a name on one line and within 64 characters, as core counts them', () => {
    const label = (name: string | undefined) => consoleMessage('x', name).text.slice(0, -3);
    expect(label(undefined)).toBe(CONSOLE_LABEL);
    for (const blank of ['', '   ', '\n', ' \t ']) expect(label(blank)).toBe(CONSOLE_LABEL);
    expect(label(' Anna \r\n  Kowalska\u0085 ')).toBe(`${CONSOLE_LABEL}, by Anna Kowalska`);
    // A tab or a no-break space alone is a space too.
    for (const blank of ['\t', '\u00a0']) {
      expect(label(`Anna${blank}Kowalska`)).toBe(`${CONSOLE_LABEL}, by Anna Kowalska`);
    }
    expect(label('Anna\u200b\u200bKowalska')).toBe(`${CONSOLE_LABEL}, by Anna Kowalska`);
    // Code points, not UTF-16 code units: a letter outside the BMP counts once and stays whole.
    expect(label('𝒜'.repeat(100))).toBe(`${CONSOLE_LABEL}, by ${'𝒜'.repeat(64)}`);
    expect(label(`${'a'.repeat(63)} b`)).toBe(`${CONSOLE_LABEL}, by ${'a'.repeat(63)}`);
  });
});

describe('out of Slack: formatting', () => {
  it.each([
    ['*bold*', '**bold**', '<p><strong>bold</strong></p>'],
    ['_italic_', '_italic_', '<p><em>italic</em></p>'],
    ['~strike~', '~~strike~~', '<p><del>strike</del></p>'],
    ['`code`', '`code`', '<p><code>code</code></p>'],
    ['*_both_*', '**_both_**', '<p><strong><em>both</em></strong></p>'],
    ['_*both*_', '_**both**_', '<p><em><strong>both</strong></em></p>'],
    ['~*_all_*~', '~~**_all_**~~', '<p><del><strong><em>all</em></strong></del></p>'],
    ['*a* _b_ ~c~', '**a** _b_ ~~c~~', '<p><strong>a</strong> <em>b</em> <del>c</del></p>'],
    ['*a*_b_', '**a**_b_', '<p><strong>a</strong><em>b</em></p>'],
    ['(*a*), "_b_".', '(**a**), "_b_".', '<p>(<strong>a</strong>), "<em>b</em>".</p>'],
    ['*bold words here*', '**bold words here**', '<p><strong>bold words here</strong></p>'],
    ['_zażółć gęślą_', '_zażółć gęślą_', '<p><em>zażółć gęślą</em></p>'],
    [
      '*bold `code` inside*',
      '**bold `code` inside**',
      '<p><strong>bold <code>code</code> inside</strong></p>',
    ],
    [
      '*<https://example.com|docs>* and _<@U0123|anna>_',
      '**[docs](https://example.com/)** and _@anna_',
      '<p><strong><a href="https://example.com/">docs</a></strong> and <em>@anna</em></p>',
    ],
  ])('formats %j', (slack, markdown, html) => {
    expect(fromSlack(slack)).toBe(markdown);
    expect(rendered(fromSlack(slack))).toBe(html);
  });

  it.each([
    // Slack formats only at word edges, on one line, with something inside.
    ['2*3*4', '2\\*3\\*4', '<p>2*3*4</p>'],
    ['snake_case_name', 'snake_case_name', '<p>snake_case_name</p>'],
    ['a_b_ and _c_d', 'a_b\\_ and \\_c_d', '<p>a_b_ and _c_d</p>'],
    ['* not bold *', '\\* not bold \\*', '<p>* not bold *</p>'],
    ['*not closed', '\\*not closed', '<p>*not closed</p>'],
    ['**', '\\*\\*', '<p>**</p>'],
    ['a ~ b ~ c', 'a \\~ b \\~ c', '<p>a ~ b ~ c</p>'],
    ['*one\ntwo*', '\\*one  \ntwo\\*', '<p>*one<br>two*</p>'],
    ['~~b~~', '\\~~~b~~\\~', '<p>~<del>b</del>~</p>'],
    ['a ` ` b', 'a \\` \\` b', '<p>a ` ` b</p>'],
    ['a `` b', 'a \\`\\` b', '<p>a `` b</p>'],
  ])('leaves %j as typed', (slack, markdown, html) => {
    expect(fromSlack(slack)).toBe(markdown);
    expect(rendered(fromSlack(slack))).toBe(html);
  });

  it('reads an unclosed backtick in one pass', () => {
    const started = performance.now();
    expect(fromSlack(`\`${'a'.repeat(40_000)}`)?.length).toBeLessThanOrEqual(4000);
    expect(performance.now() - started).toBeLessThan(250);
  });

  it('keeps code as typed: no formatting, links as their text, entities decoded once', () => {
    expect(fromSlack('`*a* <https://example.com|x> &lt;b&gt; &amp;amp;`')).toBe(
      '`*a* x <b> &amp;`',
    );
    expect(rendered(fromSlack('` padded `'))).toBe('<p><code> padded </code></p>');
    expect(fromSlack('```const a = 1 &lt; 2;\n<https://example.com>\n*not bold*```')).toBe(
      '```\nconst a = 1 < 2;\nhttps://example.com\n*not bold*\n```',
    );
    // A code block mid-line stands on its own, and its fence outgrows the backticks inside.
    const block = fromSlack('see ```a ``x`` b``` after');
    expect(block).toBe('see\n\n```\na ``x`` b\n```\n\nafter');
    expect(rendered(block)).toBe('<p>see</p><pre>a ``x`` b</pre><p>after</p>');
  });

  it('keeps line breaks, and paragraphs apart', () => {
    expect(fromSlack('one\ntwo\n\n\nthree')).toBe('one  \ntwo\n\nthree');
    expect(rendered(fromSlack('one\ntwo\n\nthree'))).toBe('<p>one<br>two</p><p>three</p>');
    expect(rendered(fromSlack('one\r\ntwo'))).toBe('<p>one<br>two</p>');
  });

  it('turns quotes into block quotes', () => {
    expect(fromSlack('&gt; quoted\n&gt; on\nafter')).toBe('> quoted  \n> on\n\nafter');
    expect(rendered(fromSlack('&gt; quoted\n&gt; on\nafter'))).toBe(
      '<blockquote><p>quoted<br>on</p></blockquote><p>after</p>',
    );
    expect(rendered(fromSlack('&gt;&gt;&gt; all\nthe rest'))).toBe(
      '<blockquote><p>all<br>the rest</p></blockquote>',
    );
    expect(rendered(fromSlack('&gt; *bold* quote\n&gt; • item'))).toBe(
      '<blockquote><p><strong>bold</strong> quote</p><ul><li>item</li></ul></blockquote>',
    );
    // Quotes don't nest, as in Slack.
    expect(rendered(fromSlack('&gt; &gt; not nested'))).toBe(
      '<blockquote><p>> not nested</p></blockquote>',
    );
    expect(rendered(fromSlack('&gt; one\n\n&gt; two'))).toBe(
      '<blockquote><p>one</p></blockquote><blockquote><p>two</p></blockquote>',
    );
  });

  it('turns bulleted and numbered lists into lists, nested by indentation', () => {
    const slack = '• one\n• _two_\n    ◦ nested\n        ▪︎ deeper\n• three\n\n1. first\n2. second';
    const markdown = fromSlack(slack);
    expect(markdown).toBe('- one\n- _two_\n  - nested\n    - deeper\n- three\n1. first\n2. second');
    expect(rendered(markdown)).toBe(
      '<ul><li>one</li><li><em>two</em><ul><li>nested<ul><li>deeper</li></ul></li></ul></li><li>three</li></ul>' +
        '<ol start="1"><li>first</li><li>second</li></ol>',
    );
    // A number that doesn't start Slack's list, and a nesting that skips a level.
    expect(rendered(fromSlack('intro\n2024. was a year\n• # not a heading'))).toBe(
      '<p>intro<br>2024. was a year</p><ul><li># not a heading</li></ul>',
    );
    expect(rendered(fromSlack('• a\n            • deep\n• b'))).toBe(
      '<ul><li>a<ul><li>deep</li></ul></li><li>b</li></ul>',
    );
    expect(rendered(fromSlack('1. a\n    1. sub\n2. b\nafter'))).toBe(
      '<ol start="1"><li>a<ol start="1"><li>sub</li></ol></li><li>b</li></ol><p>after</p>',
    );
  });
});

describe('out of Slack: links and mentions', () => {
  it('turns links into Markdown links, for http(s) and mailto only', () => {
    expect(fromSlack('See <https://example.com/a?b=1&amp;c=2|our docs>.')).toBe(
      'See [our docs](https://example.com/a?b=1&c=2).',
    );
    expect(fromSlack('<https://example.com/x>')).toBe('<https://example.com/x>');
    expect(rendered(fromSlack('<https://example.com/a_b*c>'))).toBe(
      '<p><a href="https://example.com/a_b*c">https://example.com/a_b*c</a></p>',
    );
    expect(fromSlack('<https://example.com|https://example.com>')).toBe('<https://example.com/>');
    expect(fromSlack('<mailto:help@example.com|help@example.com>')).toBe(
      '[help@example.com](mailto:help@example.com)',
    );
    expect(fromSlack('<javascript:alert(1)|click>')).toBe('click');
    expect(fromSlack('<slack://open|Open Slack>')).toBe('Open Slack');
    expect(rendered(fromSlack('<https://example.com|*star* [x] `t` &lt;b&gt;>'))).toBe(
      '<p><a href="https://example.com/">*star* [x] `t` <b></a></p>',
    );
  });

  it('shows the address when a label reads as another address', () => {
    expect(rendered(fromSlack('<https://evil.example/x|https://bank.example>'))).toBe(
      '<p><a href="https://evil.example/x">https://evil.example/x</a></p>',
    );
    expect(fromSlack('<https://evil.example|www.bank.example>')).toBe('<https://evil.example/>');
    expect(fromSlack('<https://bank.example/pay|https://bank.example>')).toBe(
      '[https\\://bank.example](https://bank.example/pay)',
    );
    expect(fromSlack('<https://example.com|our pricing>')).toBe(
      '[our pricing](https://example.com/)',
    );
  });

  it('never makes a link an image', () => {
    expect(fromSlack('!<https://example.com/p.png|x>')).toBe('\\![x](https://example.com/p.png)');
    expect(rendered(fromSlack('Look!<https://example.com/p.png|x>'))).toBe(
      '<p>Look!<a href="https://example.com/p.png">x</a></p>',
    );
    expect(fromSlack('Done! See <https://example.com|this>')).toBe(
      'Done! See [this](https://example.com/)',
    );
    // The `!` ends another reference's text, or a control character the chat drops follows it.
    for (const start of ['<tel:+48123|Call!>', 'Call!\u0001', 'Call!\u007f']) {
      expect(rendered(fromSlack(`${start}<https://example.com/p.png|x>`))).toBe(
        '<p>Call!<a href="https://example.com/p.png">x</a></p>',
      );
    }
    expect(fromSlack('\u0001# Not a heading')).toBe('\\# Not a heading');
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

  it('degrades gracefully on a link Slack made of a typed <url|label>', () => {
    // What Slack sent for a message typed with italics and a literal `<url|label>`.
    const slack =
      'Tak, _SSO przez Google_ jest w planie Business. Szczegóły: <https://askdare.vercel.app%7Ccennik|https://askdare.vercel.app|cennik>';
    const markdown = fromSlack(slack);
    expect(markdown).toBe(
      'Tak, _SSO przez Google_ jest w planie Business. Szczegóły: https\\://askdare.vercel.app\\|cennik',
    );
    expect(rendered(markdown)).toBe(
      '<p>Tak, <em>SSO przez Google</em> jest w planie Business. Szczegóły: https://askdare.vercel.app|cennik</p>',
    );
  });

  it('turns mentions into plain text', () => {
    expect(fromSlack('<@U0123ABC> and <@U0456|anna>')).toBe('@someone and @anna');
    expect(fromSlack('in <#C0123|general> or <#C0456>')).toBe('in #general or #channel');
    expect(fromSlack('<!here> <!channel> <!everyone>')).toBe('@here @channel @everyone');
    expect(fromSlack('<!subteam^S0123|@support> <!subteam^S0456>')).toBe('@support @group');
    expect(fromSlack('On <!date^1392734382^{date}|Feb 18th, 2014>')).toBe('On Feb 18th, 2014');
    expect(fromSlack('<!unknown>')).toBeUndefined();
    expect(rendered(fromSlack('<#C0123|general> first\n<@U1|*anna*>'))).toBe(
      '<p>#general first<br>@*anna*</p>',
    );
  });

  it('keeps emoji shortcodes as they are', () => {
    expect(fromSlack(':white_check_mark: :+1: _:smile:_')).toBe(
      ':white_check_mark: :+1: _:smile:_',
    );
    expect(rendered(fromSlack(':-1: :e-mail:'))).toBe('<p>:-1: :e-mail:</p>');
  });
});

describe('out of Slack: escaping', () => {
  // What a person typed, as Slack sends it (`&`, `<` and `>` escaped), shows exactly as typed:
  // one paragraph of text, with nothing Markdown or HTML would read.
  it.each([
    '# not a heading',
    '## nor this',
    '- not a list',
    '+ nor this',
    '1) nor this',
    '2024. nor this',
    '***',
    '---',
    '- - -',
    '===',
    'term\n---',
    '~~~',
    '<b>bold</b> <img src=x onerror=alert(1)> <!-- comment -->',
    '<script>alert(1)</script>',
    '[x](javascript:alert(1)) ![image](https://example.com/i.png)',
    '[ref]: https://example.com',
    '| a | b |\n|---|---|\n| 1 | 2 |',
    '&lt; &gt; &amp; &copy; &#169; &#x41; &quot;',
    'a & b && c; AT&T;',
    'back\\slash \\_ \\\\ ending\\',
    'www.example.com and https://example.com/a_b_c',
    '1.5 kg and 3.14',
    'a_b_c ł_ż',
    '(a) [b] {c} <d>',
    'trailing spaces   \nnext',
  ])('shows %j as typed', (typed) => {
    const slack = escapeForSlack(typed);
    const html = rendered(fromSlack(slack));
    const expected = typed
      .split('\n')
      .map((line) => line.trim())
      .join('<br>');
    expect(html).toBe(`<p>${expected}</p>`);
  });

  it('links an email address in text, as Slack does', () => {
    expect(rendered(fromSlack('mail anna@example.com'))).toBe(
      '<p>mail <a href="mailto:anna@example.com">anna@example.com</a></p>',
    );
  });

  it('strips the indentation that would make code', () => {
    expect(rendered(fromSlack('    indented\n\tand tabbed'))).toBe('<p>indented<br>and tabbed</p>');
  });

  it("decodes Slack's three entities once", () => {
    expect(fromSlack('a &lt; b &amp;&amp; c &gt; d')).toBe('a \\< b && c > d');
    // A person who typed `&lt;` literally: Slack sent `&amp;lt;`, and it shows as `&lt;`.
    expect(fromSlack('&amp;lt;')).toBe('\\&lt;');
    expect(rendered(fromSlack('&amp;lt;'))).toBe('<p>&lt;</p>');
    expect(rendered(fromSlack('&lt;img src=x onerror=alert(1)&gt;'))).toBe(
      '<p><img src=x onerror=alert(1)></p>',
    );
  });

  it('cuts at 4,000 code units, at a line end when one is near, and drops empty text', () => {
    expect(fromSlack('a'.repeat(5000))).toHaveLength(MAX_LIVE_TEXT);
    expect(fromSlack(`${'a'.repeat(3999)}😀`)).toHaveLength(3999);
    const lines = fromSlack(`${'a'.repeat(3000)}\n*${'b'.repeat(1500)}*`);
    expect(lines).toBe('a'.repeat(3000));
    // Never on half an escape.
    const escapes = fromSlack(`${'a'.repeat(3999)}***`);
    expect(escapes).toBe('a'.repeat(3999));
    expect(fromSlack('   ')).toBeUndefined();
    expect(fromSlack('`  `')).toBe('\\`  \\`');
    expect(fromSlack(undefined)).toBeUndefined();
    expect(fromSlack(42)).toBeUndefined();
  });

  it('stays fast on pathological input', () => {
    const started = performance.now();
    for (const input of [
      '*a '.repeat(14_000),
      '*_~'.repeat(14_000),
      '&gt; '.repeat(8000),
      '• x\n'.repeat(10_000),
      '`a'.repeat(20_000),
      '<'.repeat(40_000),
      '*'.repeat(40_000),
    ]) {
      expect(fromSlack(input)?.length).toBeLessThanOrEqual(MAX_LIVE_TEXT);
    }
    expect(performance.now() - started).toBeLessThan(2000);
  });
});
