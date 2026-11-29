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
