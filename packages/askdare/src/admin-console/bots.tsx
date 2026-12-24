/** @jsxImportSource preact */
/**
 * Each bot's resolved configuration, as the server's allowlist builds it (ADR-0032, decision 7).
 * Rendered generically: a field the server adds later shows up in its own section, by its name.
 * Every value is text; nothing is HTML.
 */
import { useState } from 'preact/hooks';
import type { BotView, ConfigView, Json, VersionView } from './types';
import { formatNumber, humanize, type IconName, TileIcon } from './ui';

/** Icons of the sections the configuration has today; a later one gets the general icon. */
const SECTION_ICONS: Readonly<Record<string, IconName>> = {
  limits: 'gauge',
  knowledge: 'book',
  attachments: 'clip',
  voice: 'mic',
  guardrails: 'shield',
  security: 'lock',
  handoff: 'person',
  forms: 'form',
  transparency: 'eye',
  widget: 'chat',
};

/** Shown in the bot's header or its own card, so left out of the sections. */
const OWN_PLACE = new Set([
  'id',
  'model',
  'instructions',
  'instructionsLocale',
  'version',
  'versions',
  'experiment',
]);

const isObject = (value: unknown): value is Json =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** How many settings a section holds, counting nested ones. */
function count(value: unknown): number {
  if (isObject(value)) return Object.values(value).reduce<number>((sum, v) => sum + count(v), 0);
  return 1;
}

function Leaf(props: { readonly value: unknown }) {
  const { value } = props;
  if (value === null || value === undefined) return <span class="ac-none">None</span>;
  if (typeof value === 'boolean') {
    return <span class={`ac-pill${value ? ' ac-pill-on' : ''}`}>{value ? 'On' : 'Off'}</span>;
  }
  if (typeof value === 'number') return <span class="ac-num">{formatNumber(value)}</span>;
  if (Array.isArray(value)) {
    if (value.length === 0) return <span class="ac-none">None</span>;
    if (value.every((item) => typeof item !== 'object' || item === null)) {
      return (
        <ul class="ac-chips">
          {value.map((item, index) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: a fixed list, never reordered
            <li key={index}>{String(item)}</li>
          ))}
        </ul>
      );
    }
    return (
      <ol class="ac-items">
        {value.map((item, index) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: a fixed list, never reordered
          <li key={index}>{isObject(item) ? <Fields value={item} /> : <Leaf value={item} />}</li>
        ))}
      </ol>
    );
  }
  if (isObject(value)) return columns(value) ? <Grid value={value} /> : <Fields value={value} />;
  const text = String(value);
  if (text === '') return <span class="ac-none">Empty</span>;
  return (
    <span class={text.length > 80 || text.includes('\n') ? 'ac-long' : undefined}>{text}</span>
  );
}

/**
 * The shared keys when every entry is a group of single values with the same keys, such as a
 * form's fields: those read best as a table, one row per entry.
 */
function columns(value: Json): readonly string[] | undefined {
  const rows = Object.values(value);
  const first = rows[0];
  if (rows.length < 2 || !isObject(first)) return undefined;
  const keys = Object.keys(first);
  const same = rows.every(
    (row) =>
      isObject(row) &&
      Object.keys(row).join() === keys.join() &&
      Object.values(row).every((cell) => cell === null || typeof cell !== 'object'),
  );
  return same && keys.length > 0 ? keys : undefined;
}

function Grid(props: { readonly value: Json }) {
  const keys = columns(props.value) ?? [];
  return (
    <div class="ac-grid">
      <table class="ac-table">
        <thead>
          <tr>
            <td />
            {keys.map((key) => (
              <th key={key} scope="col">
                {humanize(key)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {Object.entries(props.value).map(([name, row]) => (
            <tr key={name}>
              <th scope="row">{name}</th>
              {keys.map((key) => (
                <td key={key}>
                  <Leaf value={(row as Json)[key]} />
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** A group of settings: a label and its value per row, nested groups indented. */
function Fields(props: { readonly value: Json }) {
  const entries = Object.entries(props.value);
  if (entries.length === 0) return <span class="ac-none">None</span>;
  return (
    <dl class="ac-fields">
      {entries.map(([key, value]) => (
        <div key={key} class={isObject(value) && count(value) > 0 ? 'ac-group' : undefined}>
          <dt>
            {humanize(key)}
            {humanize(key).toLowerCase() !== key.toLowerCase() && <code>{key}</code>}
          </dt>
          <dd>
            <Leaf value={value} />
          </dd>
        </div>
      ))}
    </dl>
  );
}

/** A collapsed card per group of settings, with how many it holds. */
function Section(props: {
  readonly name: string;
  readonly value: unknown;
  readonly open?: boolean;
}) {
  const settings = count(props.value);
  return (
    <details class="ac-card ac-section" open={props.open}>
      <summary>
        <span class="ac-section-title">
          <TileIcon name={SECTION_ICONS[props.name] ?? 'sliders'} />
          {humanize(props.name)}
        </span>
        <span class="ac-muted">
          {settings} setting{settings === 1 ? '' : 's'}
        </span>
      </summary>
      <div class="ac-section-body">
        <Leaf value={props.value} />
      </div>
    </details>
  );
}

/** The few facts that tell bots apart, at the top. */
function facts(bot: BotView): readonly [string, string][] {
  const knowledge = bot['knowledge'];
  const tools = Array.isArray(bot['tools']) ? bot['tools'].length : 0;
  const voice = bot['voice'];
  return [
    ['Model', bot.model],
    [
      'Knowledge',
      isObject(knowledge)
        ? knowledge['kind'] === 'index'
          ? 'Search index'
          : 'Vector store'
        : 'Off',
    ],
    ['Tools', tools === 0 ? 'None' : String(tools)],
    ['Voice', isObject(voice) ? String(voice['model']) : 'Off'],
    ['Attachments', isObject(bot['attachments']) ? 'On' : 'Off'],
  ];
}

/** The bot's prompt versions (ADR-0039), its own first; older servers send none. */
const versionsOf = (bot: BotView): readonly VersionView[] =>
  Array.isArray(bot['versions']) ? (bot['versions'] as VersionView[]) : [];

/** How a version shares new conversations: its percentage, or none without an experiment. */
const shareOf = (version: VersionView): string =>
  version.share === null ? 'No experiment' : `${version.share}% of new conversations`;

function Instructions(props: {
  readonly bot: BotView;
  readonly title?: string;
  readonly version?: VersionView;
}) {
  const [all, setAll] = useState(false);
  const instructions = props.version?.instructions ?? props.bot.instructions;
  const long = instructions.split('\n').length > 12 || instructions.length > 900;
  const locale = props.bot['instructionsLocale'];
  return (
    // No aria-labelledby to the headings inside (here and on the article): Firefox crashes on an
    // element labelled by a heading inside it (seen with axe in CI, Playwright 1.65).
    <section class="ac-card">
      <div class="ac-card-head">
        <h3>
          <TileIcon name="doc" />
          {props.title ?? 'Instructions'}
        </h3>
        {props.version ? (
          <span class="ac-muted">{shareOf(props.version)}</span>
        ) : (
          typeof locale === 'string' && (
            <span class="ac-muted">As an anonymous visitor in {locale} sees them</span>
          )
        )}
      </div>
      <pre class={`ac-pre${long && !all ? ' ac-clamped' : ''}`}>{instructions}</pre>
      {long && (
        <button
          type="button"
          class="ac-btn ac-ghost ac-small"
          aria-expanded={all}
          onClick={() => setAll(!all)}
        >
          {all ? 'Show less' : 'Show all'}
        </button>
      )}
    </section>
  );
}

/**
 * The bot's own version and its experiment, then every other version's instructions (ADR-0039).
 * Nothing for a bot with only its own, unnamed version.
 */
function Versions(props: { readonly bot: BotView }) {
  const versions = versionsOf(props.bot);
  const experiment = props.bot['experiment'];
  const [own, ...others] = versions;
  if (!own || (others.length === 0 && own.name === 'default')) return null;
  return (
    <>
      <section class="ac-card">
        <div class="ac-card-head">
          <h3>
            <TileIcon name="sliders" />
            Versions
          </h3>
          <span class="ac-muted">
            {typeof experiment === 'string' ? `Experiment ${experiment}` : 'No experiment'}
          </span>
        </div>
        <div class="ac-grid">
          <table class="ac-table">
            <thead>
              <tr>
                <th scope="col">Version</th>
                <th scope="col">Share of new conversations</th>
              </tr>
            </thead>
            <tbody>
              {versions.map((version) => (
                <tr key={version.name}>
                  <th scope="row">
                    {version.name}
                    {version === own && <span class="ac-muted"> (the bot's own)</span>}
                  </th>
                  <td class="ac-num">
                    {version.share === null
                      ? version === own
                        ? '100%'
                        : '0%'
                      : `${version.share}%`}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
      {others.map((version) => (
        <Instructions
          key={version.name}
          bot={props.bot}
          version={version}
          title={`Instructions: ${version.name}`}
        />
      ))}
    </>
  );
}

/** The own instructions' title, naming the version once the bot has a name or another one. */
function ownTitle(bot: BotView): string {
  const [own, ...others] = versionsOf(bot);
  return own && (others.length > 0 || own.name !== 'default')
    ? `Instructions: ${own.name}`
    : 'Instructions';
}

function Bot(props: { readonly bot: BotView }) {
  const { bot } = props;
  const general: Json = {};
  const groups: [string, unknown][] = [];
  for (const [key, value] of Object.entries(bot)) {
    if (OWN_PLACE.has(key)) continue;
    // Groups of settings get a card each; single values and switched-off groups ("None") stay here.
    if (isObject(value)) groups.push([key, value]);
    else general[key] = value;
  }
  return (
    <article class="ac-bot">
      <header class="ac-card ac-bot-head">
        <h2>{bot.id}</h2>
        <dl class="ac-facts">
          {facts(bot).map(([label, value]) => (
            <div key={label}>
              <dt>{label}</dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>
      </header>
      <Instructions bot={bot} title={ownTitle(bot)} />
      <Versions bot={bot} />
      <Section name="general" value={general} open />
      {groups.map(([key, value]) => (
        <Section key={key} name={key} value={value} />
      ))}
    </article>
  );
}

export function Bots(props: { readonly config: ConfigView }) {
  const { bots } = props.config;
  const [current, setCurrent] = useState(bots[0]?.id);
  const bot = bots.find((candidate) => candidate.id === current) ?? bots[0];
  if (!bot) return <p class="ac-muted">This app has no bots.</p>;
  return (
    <div class="ac-split">
      <nav class="ac-side" aria-label="Bots">
        <ul>
          {bots.map((item) => (
            <li key={item.id}>
              <button
                type="button"
                aria-current={item.id === bot.id ? 'true' : undefined}
                onClick={() => setCurrent(item.id)}
              >
                <span>{item.id}</span>
                <small>{item.model}</small>
              </button>
            </li>
          ))}
        </ul>
      </nav>
      {/* Keyed, so a bot's open sections don't carry over to the next. */}
      <Bot key={bot.id} bot={bot} />
    </div>
  );
}
