/** What the console's API answers, as far as the views read it. */
export type Json = Record<string, unknown>;

export interface BotView extends Json {
  readonly id: string;
  readonly model: string;
  readonly instructions: string;
}

export interface ConfigView {
  readonly bots: readonly BotView[];
  readonly store: { readonly name: string; readonly transcripts: boolean } | null;
  readonly retentionDays: number;
}

export interface Citation {
  readonly index: number;
  readonly title: string;
  readonly url?: string | undefined;
}

/** Where a handoff or a form happened under an answer. */
export interface Markers {
  readonly handoff?: string | undefined;
  readonly forms?: readonly { name: string; purpose: string; state: string }[] | undefined;
}

/** A form's fields as the configuration view lists them (ADR-0031): no labels, no values. */
export interface FormSpec {
  readonly fields: Readonly<
    Record<string, { readonly type: string; readonly required: boolean; readonly toModel: boolean }>
  >;
}

/** The playground's `console.handoff` frame: what `onHandoff` would have got. */
export interface HandoffPreview {
  readonly trigger: string;
  readonly reason: string;
  readonly available: boolean;
  readonly contact?: readonly string[] | undefined;
  readonly summary?: string | undefined;
  readonly transcript?: number | undefined;
}
