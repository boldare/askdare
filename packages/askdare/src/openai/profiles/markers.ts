/*
 * Some models close a sentence with a citation marker in lenticular brackets that names where they
 * read it, such as 【untrusted_tool_result.results[0].text】 (spike S6b). It means nothing to a
 * visitor, and it is not the `[id]` askdare asks for, so profiles take it out (ADR-0042, decision
 * 7). OpenAI's own markers arrive as annotations and never pass here.
 */

/** Longest marker, brackets included; past it, held text goes out as it is. */
const HOLD_LIMIT = 200;

/**
 * What makes the content of 【…】 a marker: OpenAI's `†`, or a data path, which is ASCII without
 * spaces and has an underscore or an index. Everything else stays, since 【重要】 or 【FAQ】 is how
 * Chinese and Japanese text sets off a heading. Pending: extend it with what the live run records.
 */
const MARKER_CONTENT = /†|^(?=[^_[]*(?:_|\[\d+\]))[\w$.[\]:/-]+$/;

const MARKER = /【([^【】]*)】/g;

/** Removes the markers of a finished text. */
export function stripMarkers(text: string): string {
  return text.replace(MARKER, (marker, content: string) =>
    marker.length <= HOLD_LIMIT && MARKER_CONTENT.test(content) ? '' : marker,
  );
}

/**
 * {@link stripMarkers} for streamed text: from an open `【`, text is held back until its `】` or
 * 200 characters, whichever comes first, so a marker split across deltas still goes.
 */
export class MarkerStripper {
  #held = '';

  /** Takes the next delta and returns the text that can go out now, possibly empty. */
  push(delta: string): string {
    const text = this.#held + delta;
    const open = text.lastIndexOf('【');
    const holds = open !== -1 && text.indexOf('】', open) === -1 && text.length - open < HOLD_LIMIT;
    const end = holds ? open : text.length;
    this.#held = text.slice(end);
    return stripMarkers(text.slice(0, end));
  }

  /** What is still held at the end of the text. */
  flush(): string {
    const held = this.#held;
    this.#held = '';
    return held;
  }
}
