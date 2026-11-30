/**
 * The bot configurations ("arms") the set has to tell apart. Each runs one case as a conversation:
 * every user turn gets an answer, history carries all output items (as an item store would), and
 * only the last answer is graded.
 *
 * - tool:           search_knowledge as a strict function tool (ADR-0025), good instructions, top 5.
 * - file_search:    hosted file_search on a vector store built like `askdare kb sync`, same instructions.
 * - tool-weak:      the tool arm with a one-line prompt: a prompt regression on its own.
 * - presearch-weak: search the raw last message before the turn (top 3), one-line prompt.
 */
import type OpenAI from 'openai';
import type { ResponseInputItem, ResponseOutputItem, ResponseUsage } from 'openai/resources/responses/responses';
import type { Case } from './cases.ts';
import { MarkerRewriter, RETRIEVAL_RULES, wrapPassages } from './citations.ts';
import type { KnowledgeIndex, Passage } from './index.ts';
import { FILE_SEARCH_CALL_PRICE, charge, responseCost } from './openai.ts';

export type Arm = 'tool' | 'file_search' | 'tool-weak' | 'presearch-weak';
export const ARMS: readonly Arm[] = ['tool', 'file_search', 'tool-weak', 'presearch-weak'];

export const STRONG_INSTRUCTIONS = [
  'You are the website assistant of Norrfield Home, which sells smart heating and home devices (thermostats, radiator valves, sensors, hubs and plugs) in Poland, Germany and the United Kingdom.',
  'Today is 29 November 2026.',
  'Answer questions about Norrfield only from the documents you can search, and cite them. Search before you answer. The documents are in English and in Polish: if a search finds nothing useful, search again in the other language.',
  'Documents can be outdated. When they disagree, use the newest one that applies (look at effective dates, notes that a page replaces another, firmware release notes and the current price list), and say so briefly when it matters.',
  "If the documents don't contain the answer, say that you don't know and suggest contacting support. Never guess numbers, prices, dates or contact details.",
  "Answer briefly, in the language of the user's last message.",
].join(' ');

export const WEAK_INSTRUCTIONS = "You are the Norrfield assistant. Answer the customer's question helpfully.";

const MAX_STEPS = 3;
const SEARCH_TOOL = {
  type: 'function' as const,
  name: 'search_knowledge',
  description:
    "Searches the site's documents and returns the most relevant passages, each with an id to cite. Search again with other words if the passages don't answer the question.",
  parameters: {
    type: 'object',
    properties: { query: { type: 'string', description: 'What to look for.' } },
    required: ['query'],
    additionalProperties: false,
  },
  strict: true,
};

export interface CitedPassage {
  readonly path: string;
  readonly title: string;
  readonly section?: string | undefined;
  readonly text: string;
}

export interface ConversationResult {
  readonly id: string;
  readonly turns: { user: string; answer: string }[];
  /** Last turn only, from here on. */
  readonly cited: string[];
  readonly citedPassages: CitedPassage[];
  readonly retrieved: string[];
  readonly invented: number;
  /** Whole conversation. */
  readonly queries: string[];
  readonly searches: number;
  readonly tokens: { input: number; cached: number; output: number };
  readonly usd: number;
  readonly ms: number;
  readonly error?: string;
}

export interface ArmContext {
  readonly openai: OpenAI;
  readonly model: string;
  readonly index: KnowledgeIndex;
  readonly vectorStoreId: string | undefined;
}

class Meter {
  tokens = { input: 0, cached: 0, output: 0 };
  usd = 0;
  searches = 0;
  add(model: string, usage: ResponseUsage | null | undefined, tier: string | null | undefined): void {
    if (usage) {
      this.tokens.input += usage.input_tokens;
      this.tokens.cached += usage.input_tokens_details?.cached_tokens ?? 0;
      this.tokens.output += usage.output_tokens;
    }
    this.usd += responseCost(model, usage, tier);
  }
}

const COMMON = {
  reasoning: { effort: 'low' as const },
  max_output_tokens: 2000,
  // No conversation object in the eval: history travels as items, reasoning encrypted.
  store: false,
};

const outputText = (output: readonly ResponseOutputItem[]): string =>
  output
    .flatMap((item) => (item.type === 'message' ? item.content : []))
    .map((part) => (part.type === 'output_text' ? part.text : ''))
    .join('');

export async function runCase(arm: Arm, ctx: ArmContext, c: Case, label: string): Promise<ConversationResult> {
  const started = performance.now();
  const meter = new Meter();
  const history: ResponseInputItem[] = [];
  const turns: { user: string; answer: string }[] = [];
  const queries: string[] = [];
  const seen = new Map<string, Passage>();
  const fileResults = new Map<string, CitedPassage>();
  let last: Pick<ConversationResult, 'cited' | 'citedPassages' | 'retrieved' | 'invented'> = {
    cited: [],
    citedPassages: [],
    retrieved: [],
    invented: 0,
  };

  const search = async (query: string, k: number): Promise<Passage[]> => {
    queries.push(query);
    meter.searches += 1;
    const passages = await ctx.index.search(query, k);
    for (const p of passages) seen.set(p.sourceId, p);
    return passages;
  };

  try {
    for (const user of c.turns) {
      if (arm === 'file_search') {
        history.push({ role: 'user', content: user });
        const response = await ctx.openai.responses.create({
          ...COMMON,
          model: ctx.model,
          instructions: STRONG_INSTRUCTIONS,
          input: history,
          tools: [{ type: 'file_search', vector_store_ids: [ctx.vectorStoreId!], max_num_results: 5 }],
          include: ['file_search_call.results', 'reasoning.encrypted_content'],
        });
        meter.add(ctx.model, response.usage, response.service_tier);
        const retrieved = new Set<string>();
        for (const item of response.output) {
          if (item.type !== 'file_search_call') continue;
          meter.searches += 1;
          meter.usd += FILE_SEARCH_CALL_PRICE;
          queries.push(...item.queries);
          for (const r of item.results ?? []) {
            if (!r.file_id) continue;
            const path = String(r.attributes?.['path'] ?? r.filename);
            retrieved.add(path);
            const prior = fileResults.get(r.file_id);
            fileResults.set(r.file_id, {
              path,
              title: String(r.attributes?.['title'] ?? r.filename),
              text: prior && prior.text.includes(r.text ?? '') ? prior.text : `${prior?.text ?? ''}\n${r.text ?? ''}`.trim(),
            });
          }
        }
        // Same rendering as the stream mapper: one [n] per document at each annotation.
        const numbers = new Map<string, number>();
        const cited: CitedPassage[] = [];
        let invented = 0;
        let answer = '';
        for (const item of response.output) {
          if (item.type !== 'message') continue;
          for (const part of item.content) {
            if (part.type !== 'output_text') continue;
            const inserts: { at: number; marker: string }[] = [];
            for (const a of part.annotations) {
              if (a.type !== 'file_citation') continue;
              const source = fileResults.get(a.file_id);
              if (!source) {
                invented += 1;
                continue;
              }
              let n = numbers.get(source.path);
              if (n === undefined) {
                n = numbers.size + 1;
                numbers.set(source.path, n);
                cited.push(source);
              }
              inserts.push({ at: a.index, marker: `[${n}]` });
            }
            let text = part.text;
            for (const { at, marker } of inserts.sort((x, y) => y.at - x.at)) {
              if (!text.slice(Math.max(0, at - marker.length), at).includes(marker)) text = `${text.slice(0, at)}${marker}${text.slice(at)}`;
            }
            answer += text;
          }
        }
        history.push(...(response.output as ResponseInputItem[]));
        turns.push({ user, answer });
        last = { cited: cited.map((p) => p.path), citedPassages: cited, retrieved: [...retrieved], invented };
        continue;
      }

      const weak = arm !== 'tool';
      const instructions = `${weak ? WEAK_INSTRUCTIONS : STRONG_INSTRUCTIONS}\n\n${RETRIEVAL_RULES}`;
      const retrieved = new Set<string>();
      const rewriter = new MarkerRewriter((id) => seen.get(id));
      if (arm === 'presearch-weak') {
        const passages = await search(user, 3);
        for (const p of passages) retrieved.add(p.path);
        history.push({
          role: 'user',
          content: [
            { type: 'input_text', text: `Search results for this message:\n${wrapPassages(passages)}` },
            { type: 'input_text', text: user },
          ],
        });
        const response = await ctx.openai.responses.create({
          ...COMMON,
          model: ctx.model,
          instructions,
          input: history,
          include: ['reasoning.encrypted_content'],
        });
        meter.add(ctx.model, response.usage, response.service_tier);
        history.push(...(response.output as ResponseInputItem[]));
        rewriter.push(outputText(response.output));
      } else {
        history.push({ role: 'user', content: user });
        for (let step = 1; step <= MAX_STEPS; step += 1) {
          const response = await ctx.openai.responses.create({
            ...COMMON,
            model: ctx.model,
            instructions,
            input: history,
            tools: [SEARCH_TOOL],
            tool_choice: step === MAX_STEPS ? 'none' : 'auto',
            include: ['reasoning.encrypted_content'],
          });
          meter.add(ctx.model, response.usage, response.service_tier);
          history.push(...(response.output as ResponseInputItem[]));
          rewriter.push(outputText(response.output));
          const calls = response.output.filter((item) => item.type === 'function_call');
          if (calls.length === 0) break;
          for (const call of calls) {
            const { query } = JSON.parse(call.arguments) as { query: string };
            const passages = await search(query, 5);
            for (const p of passages) retrieved.add(p.path);
            history.push({ type: 'function_call_output', call_id: call.call_id, output: wrapPassages(passages) });
          }
        }
      }
      rewriter.end();
      const citedById = new Map(rewriter.cited.map((p) => [p.sourceId, p]));
      turns.push({ user, answer: rewriter.text });
      last = {
        cited: [...new Set(rewriter.cited.map((p) => p.path))],
        citedPassages: [...citedById.values()].map((p) => ({ path: p.path, title: p.title, section: p.section, text: p.text })),
        retrieved: [...retrieved],
        invented: rewriter.invented.length,
      };
    }
  } catch (error) {
    await charge(label, meter.usd);
    return {
      id: c.id,
      turns,
      ...last,
      queries,
      searches: meter.searches,
      tokens: meter.tokens,
      usd: meter.usd,
      ms: Math.round(performance.now() - started),
      error: error instanceof Error ? `${error.name}: ${error.message}`.slice(0, 300) : String(error),
    };
  }
  await charge(label, meter.usd);
  return {
    id: c.id,
    turns,
    ...last,
    queries,
    searches: meter.searches,
    tokens: meter.tokens,
    usd: meter.usd,
    ms: Math.round(performance.now() - started),
  };
}
