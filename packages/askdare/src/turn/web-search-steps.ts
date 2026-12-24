import type { TurnRequest } from '../gateway';

/** Counts a failure of the counters by its kind only: a store error may quote its key. */
function counterFailed(error: unknown): void {
  const kind = error instanceof Error ? error.name : typeof error;
  console.error(`[askdare] could not count a web search: ${kind}.`);
}

/**
 * A turn's web searches (ADR-0038, decision 3): whether a step may search, and how often. `perTurn`
 * and the day's counters bound them; with `when: 'fallback'` and the bot's own index, a step may
 * search only once a `search_knowledge` call of this turn returned no passages.
 */
export class WebSearchSteps {
  readonly #request: TurnRequest;
  /** Searches started in this turn. */
  #started = 0;
  /** Whether a `search_knowledge` call of this turn found nothing. */
  #knowledgeEmpty = false;
  /** Searches the next step may run; set by `prepare`. */
  allowed = 0;
  readonly #counting: Promise<void>[] = [];

  constructor(request: TurnRequest) {
    this.#request = request;
  }

  /** Remembers what a `search_knowledge` call returned. */
  searchedKnowledge(passages: number): void {
    if (passages === 0) this.#knowledgeEmpty = true;
  }

  /** Decides how many searches the next step may run; 0 takes the tool out of `allowed_tools`. */
  async prepare(): Promise<number> {
    const { bot, webSearch } = this.#request;
    const config = bot.webSearch;
    this.allowed = 0;
    if (!config) return 0;
    // Enforced only with the bot's own index; with a vector store the instructions ask for it.
    if (config.when === 'fallback' && bot.knowledge?.index && !this.#knowledgeEmpty) return 0;
    const left = config.limits.perTurn - this.#started;
    if (left <= 0) return 0;
    // An exhausted counter takes the tool out until the next day. A store that fails is the
    // same as one that is exhausted: searches cost money, so this fails closed.
    const today = webSearch ? await webSearch.left().catch(() => 0) : left;
    this.allowed = Math.max(0, Math.min(left, today));
    return this.allowed;
  }

  /** Counts a search as it starts: it stays counted whatever it returns. */
  started(): void {
    this.#started += 1;
    const counting = this.#request.webSearch?.count(1).catch(counterFailed);
    if (counting) this.#counting.push(counting);
  }

  /** Waits for the counters of the searches started so far. */
  async settled(): Promise<void> {
    await Promise.all(this.#counting.splice(0));
  }
}
