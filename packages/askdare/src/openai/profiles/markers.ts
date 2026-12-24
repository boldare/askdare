/*
 * Some models close a sentence with a citation marker in lenticular brackets that names where they
 * read it, such as 【untrusted_tool_result.results[0].text】 (spike S6b). It means nothing to a
 * visitor, and it is not the `[id]` askdare asks for, so profiles take it out (ADR-0042, decision
 * 7). OpenAI's own markers arrive as annotations and never pass here.
 *
 * Only what is certainly one goes: Chinese and Japanese text sets off anything in these brackets,
 * 【API_KEY】 included, and losing a word of the answer is worse than a stray marker.
 */

/** Longest marker, brackets included; past it, held text goes out as it is. */
const HOLD_LIMIT = 200;

/**
 * A path into a tool result, by the key askdare wraps every result in, as S6b recorded; or OpenAI's
 * form, such as 【4:0†source】. Pending: extend it with what the live run records.
 */
const MARKER = /^【(?:untrusted_tool_result(?:\.\w+|\[\d+\])*|\d+(?::\d+)*†[^【】`\n]*)】$/;

/** What may stand before a code fence on its line: indentation, quotes and list markers. */
const FENCE_PREFIX = /^[\s>]*(?:(?:[-*+]|\d{1,9}[.)])[ \t]+)*$/;
const PREFIX_CHAR = /[\s>*+\-\d.)]/;
const INDENTED = /^(?: {4}| {0,3}\t)/;
/** The longest line start that is looked at. */
const PREFIX_LIMIT = 64;

/**
 * Whether the end of a text is inside Markdown code, one character at a time, so it works across
 * deltas. A simple reading that leans towards "code": a backtick without its pair opens a span
 * until the paragraph ends, and an indented line counts as code in a list too.
 */
class CodeTracker {
  #fence: { readonly char: string; readonly size: number } | undefined;
  /** The backticks that opened a code span; 0 outside one. */
  #span = 0;
  /** Backticks or tildes just read, whose run may go on. */
  #run = { char: '', size: 0, startsLine: false };
  /** The line so far while it holds only what may precede a fence. */
  #prefix: string | undefined = '';
  #indented = false;
  /** On the line that opened the fence. */
  #opening = false;
  /** The line closes the fence if nothing else follows. */
  #closing = false;

  inCode(): boolean {
    this.#endRun();
    return this.#fence !== undefined || this.#span > 0 || this.#indented;
  }

  read(text: string): void {
    for (const char of text) this.#read(char);
  }

  #read(char: string): void {
    if (char === '`' || char === '~') {
      if (this.#run.char !== char) {
        this.#endRun();
        const startsLine = this.#prefix !== undefined && FENCE_PREFIX.test(this.#prefix);
        this.#run = { char, size: 0, startsLine };
      }
      this.#run.size += 1;
      this.#prefix = undefined;
      return;
    }
    this.#endRun();
    if (char === '\n') {
      if (this.#closing) this.#fence = undefined;
      // A blank line ends the paragraph, and a span can't cross it.
      if (this.#prefix !== undefined && /^[\s>]*$/.test(this.#prefix)) this.#span = 0;
      this.#prefix = '';
      this.#indented = this.#opening = this.#closing = false;
      return;
    }
    if (char.trim() !== '') this.#closing = false;
    if (this.#prefix === undefined) return;
    const prefix = this.#prefix + char;
    if (INDENTED.test(prefix)) this.#indented = true;
    this.#prefix = PREFIX_CHAR.test(char) && prefix.length <= PREFIX_LIMIT ? prefix : undefined;
  }

  #endRun(): void {
    const { char, size, startsLine } = this.#run;
    if (size === 0) return;
    this.#run = { char: '', size: 0, startsLine: false };
    const fence = this.#fence;
    if (fence) {
      if (this.#opening && char === '`' && fence.char === '`') {
        // Backticks after the opening ones: it was a span on one line, not a fence.
        this.#fence = undefined;
        this.#opening = false;
        this.#span = size === fence.size ? 0 : fence.size;
      } else this.#closing = startsLine && char === fence.char && size >= fence.size;
    } else if (startsLine && size >= 3 && size !== this.#span) {
      this.#fence = { char, size };
      this.#opening = true;
      this.#span = 0;
    } else if (char === '`') {
      if (this.#span === 0) this.#span = size;
      else if (this.#span === size) this.#span = 0;
    }
  }
}

/** Removes the markers of a finished text. */
export function stripMarkers(text: string): string {
  const stripper = new MarkerStripper();
  return stripper.push(text) + stripper.flush();
}

/**
 * Takes the markers out of streamed text, except inside code: from an open `【`, text is held back
 * until its `】` or 200 characters, whichever comes first, so a marker split across deltas still
 * goes.
 */
export class MarkerStripper {
  #held = '';
  #code = new CodeTracker();

  /** Takes the next delta and returns the text that can go out now, possibly empty. */
  push(delta: string): string {
    let out = '';
    let rest = delta;
    const pass = (text: string): void => {
      this.#code.read(text);
      out += text;
    };
    while (rest !== '') {
      if (this.#held === '') {
        const open = rest.indexOf('【');
        if (open === -1) {
          pass(rest);
          break;
        }
        pass(rest.slice(0, open));
        rest = rest.slice(open + 1);
        if (this.#code.inCode()) pass('【');
        else this.#held = '【';
        continue;
      }
      // Up to the next bracket, or to where holding ends.
      const room = HOLD_LIMIT - this.#held.length;
      const bracket = rest.slice(0, room).search(/[【】]/);
      const end = bracket === -1 ? Math.min(room, rest.length) : bracket;
      this.#held += rest.slice(0, end);
      rest = rest.slice(end);
      if (bracket !== -1 && rest.startsWith('】')) {
        this.#held += '】';
        rest = rest.slice(1);
        if (!MARKER.test(this.#held)) pass(this.#held);
        this.#held = '';
      } else if (bracket !== -1 || this.#held.length >= HOLD_LIMIT) {
        pass(this.#held);
        this.#held = '';
      }
    }
    return out;
  }

  /** What is still held at the end of the text; the next one starts afresh. */
  flush(): string {
    const held = this.#held;
    this.#held = '';
    this.#code = new CodeTracker();
    return held;
  }
}
