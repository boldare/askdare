/** @jsxImportSource preact */
/**
 * The admin console (ADR-0016 stage 1, ADR-0032): sign-in, each bot's configuration, doctor, a
 * playground and, with an admin store, the stored conversations and the dashboard. Built by Vite
 * and inlined into the package by scripts/inline-assets.mjs. Whatever the server sends is rendered
 * as text; model answers go through the chat's sanitized Markdown renderer, never as HTML.
 */
import { type ComponentChildren, render } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { call, setToken, whenSignedOut } from './api';
import { Bots } from './bots';
import { Conversations } from './conversations';
import { Dashboard } from './dashboard';
import { Doctor, forgetDoctorRun } from './doctor';
import { createLivePoll, type LivePoll } from './live-poll';
import { BoldareLogo, Orb } from './marks';
import { Playground } from './playground';
import { SignIn } from './sign-in';
import { Thread } from './thread';
import { type ConfigView, can, type SessionView } from './types';
import { describeError, ErrorNotice, Icon, type IconName, Lazy, lazyView, Spinner } from './ui';
import './console.css';

/** The Tests view, from a chunk of its own: only a `developer` who opens it needs it. */
const tests = lazyView(() => import('./tests').then((module) => module.Tests));
/**
 * The Live view (ADR-0055, decision 3), from a chunk of its own: only a user who may answer needs
 * it. The chunk shares `api` and `ui` with the page. Everything else reaches it through its props
 * and `startLive`, so the page and its chunks keep one shared chunk.
 */
const live = lazyView(() => import('./live').then((module) => module.Live));

/** Stops the poll and the Live chunk's work. `quiet` sends nothing, for a session already over. */
let stopLive: ((quiet: boolean) => void) | undefined;

const root = document.getElementById('askdare-console');
const [dashboardScript, dashboardStyle] = (root?.dataset['dashboard'] ?? '').split(' ');

const VIEWS = [
  'Live',
  'Bots',
  'Doctor',
  'Playground',
  'Tests',
  'Conversations',
  'Dashboard',
] as const;
type View = (typeof VIEWS)[number];
const VIEW_ICONS: Readonly<Record<View, IconName>> = {
  Live: 'person',
  Bots: 'bots',
  Doctor: 'doctor',
  Playground: 'chat',
  Tests: 'ok',
  Conversations: 'inbox',
  Dashboard: 'chart',
};

function intro(view: View, session: SessionView): ComponentChildren {
  switch (view) {
    case 'Live':
      return 'Chats with visitors who asked for a person. Your replies go to the visitor’s chat, and End chat brings the bot back.';
    case 'Bots':
      return (
        <>
          What each bot runs with, as the server resolved it. Read-only: it changes in your app’s{' '}
          <code>askdare.config.ts</code>.
        </>
      );
    case 'Doctor':
      return 'Live checks of every bot with this server’s OpenAI key and stores.';
    case 'Playground':
      return 'Talk to a bot as a visitor would. These are real turns: they count against the bot’s limits and budgets and reach onUsage.';
    case 'Tests':
      return 'Each bot’s test cases from eval.cases, run through the same path as npx @boldare/askdare eval. These are real turns: they count against the bot’s limits and budgets and reach onUsage. Results stay in this page.';
    case 'Conversations':
      return `The last ${session.retentionDays} days in the admin store “${session.store?.name ?? ''}”.${
        session.store?.transcripts
          ? ''
          : ' Transcripts are off (admin.transcripts), so a review shows what the conversation store still holds.'
      }`;
    case 'Dashboard':
      return 'Cost, ratings, unanswered questions, leads and handoffs over time.';
  }
}

/** Each bot's language, `auto` included, for drafts from 👎 answers. */
const languagesOf = (config: ConfigView): Record<string, string> =>
  Object.fromEntries(
    config.bots.map((bot) => [
      bot.id,
      String((bot['widget'] as { locale?: unknown } | undefined)?.locale ?? 'auto'),
    ]),
  );

function Console(props: { readonly session: SessionView; readonly onSignOut: () => void }) {
  const { session } = props;
  const { role } = session;
  // The views of the role (ADR-0034); the server refuses the others whatever the page shows.
  const views = VIEWS.filter((name) =>
    name === 'Live'
      ? session.live
      : name === 'Dashboard'
        ? dashboardScript && session.dashboard
        : name === 'Conversations'
          ? session.store && can(role, 'reviewer')
          : can(role, name === 'Bots' ? 'reviewer' : 'developer'),
  );
  // A viewer never needs the bots' configuration, and isn't sent it.
  const needsConfig = can(role, 'reviewer');
  const [config, setConfig] = useState<ConfigView>();
  const [view, setView] = useState<View | undefined>(views[0]);
  const [reviewing, setReviewing] = useState<string>();
  const [error, setError] = useState<string>();
  const heading = useRef<HTMLHeadingElement>(null);
  const moved = useRef(false);
  const [poll] = useState<LivePoll | undefined>(
    () => session.live && createLivePoll(session.live.checkSeconds),
  );
  // The page's clock when the token arrived, to read the server's times against (ADR-0055).
  const [startedAt] = useState(Date.now);
  const [waiting, setWaiting] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: once per session
  useEffect(() => {
    if (!needsConfig) return;
    call<ConfigView>('config')
      .then(setConfig)
      .catch((failure: unknown) => setError(describeError(failure)));
  }, []);
  // biome-ignore lint/correctness/useExhaustiveDependencies: once per session
  useEffect(() => {
    if (!poll) return;
    let stopChunk: ((quiet: boolean) => void) | undefined;
    let stopped = false;
    const stop = (quiet: boolean): void => {
      if (stopped) return;
      stopped = true;
      stopLive = undefined;
      stopChunk?.(quiet);
      poll.stop();
    };
    stopLive = stop;
    const unsubscribe = poll.subscribe(() => setWaiting(poll.count()));
    poll.start();
    // Taking chats, renewal and alerts. Without the chunk, Lazy's notice says so, and the
    // session simply isn't renewed.
    import('./live').then(
      (module) => {
        if (stopped) return;
        stopChunk = module.startLive({ poll, session, startedAt, show: () => go('Live') });
      },
      () => {},
    );
    return () => {
      unsubscribe();
      stop(true);
    };
  }, []);
  // After a switch (not on the first view), focus lands on the new view's heading.
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs on each switch of view
  useEffect(() => {
    // A review the dashboard opened focuses its own heading.
    if (moved.current && !reviewing) heading.current?.focus();
    moved.current = true;
  }, [view]);
  const go = (next: View): void => {
    setReviewing(undefined);
    setView(next);
  };
  return (
    <div class="ac-app">
      <a class="ac-skip" href="#ac-content">
        Skip to content
      </a>
      <header class="ac-bar">
        <div class="ac-bar-inner">
          <div class="ac-brand">
            <BoldareLogo />
            <span class="ac-product">
              askdare
              <small class="ac-gradient-text">Admin console</small>
            </span>
          </div>
          <nav class="ac-tabs" aria-label="Console">
            {views.map((name) => (
              <button
                key={name}
                type="button"
                aria-current={view === name ? 'page' : undefined}
                onClick={(event) => {
                  // On a phone the views scroll sideways: keep the chosen one in sight.
                  event.currentTarget.scrollIntoView({ block: 'nearest', inline: 'nearest' });
                  go(name);
                }}
              >
                <Icon name={VIEW_ICONS[name]} />
                {name}
                {name === 'Live' && waiting > 0 && (
                  <>
                    {' '}
                    <span class="ac-badge">
                      {waiting}
                      <span class="ac-sr"> waiting</span>
                    </span>
                  </>
                )}
              </button>
            ))}
          </nav>
          <button
            type="button"
            class="ac-btn ac-ghost ac-small ac-signout"
            onClick={props.onSignOut}
          >
            <Icon name="signOut" />
            <span class="ac-signout-text">Sign out</span>
          </button>
        </div>
      </header>
      <main class="ac-main" id="ac-content">
        <header class="ac-page-head">
          <h1 ref={heading} tabIndex={-1}>
            {view ?? 'Nothing to show'}
          </h1>
          {view ? (
            <p class="ac-lead">{intro(view, session)}</p>
          ) : (
            <p class="ac-lead">
              Your role, {role}, sees the dashboard, and this app has none. Ask whoever runs it for
              another role.
            </p>
          )}
        </header>
        {error && <ErrorNotice>{error}</ErrorNotice>}
        {needsConfig && !config && !error && view !== 'Live' && (
          <Spinner label="Loading the configuration…" />
        )}
        {poll && view === 'Live' && (
          <Lazy view={live} props={{ poll, session, startedAt, Thread }} />
        )}
        {config && view === 'Bots' && <Bots config={config} />}
        {config && view === 'Doctor' && <Doctor bots={config.bots} />}
        {config && view === 'Playground' && <Playground bots={config.bots} />}
        {config && view === 'Tests' && <Lazy view={tests} props={{ bots: config.bots }} />}
        {config && view === 'Conversations' && (
          <Conversations
            retentionDays={session.retentionDays}
            bots={session.bots}
            scoped={session.scoped}
            reviewing={reviewing}
            canDelete={can(role, 'owner')}
            languages={languagesOf(config)}
            times={session.times}
            onLive={
              poll &&
              ((chat) => {
                go('Live');
                poll.open(chat?.target, chat);
              })
            }
          />
        )}
        {view === 'Dashboard' && dashboardScript && dashboardStyle && (
          <Dashboard
            script={dashboardScript}
            style={dashboardStyle}
            role={role}
            bots={session.scoped ? session.bots : undefined}
            onReview={(reference) => {
              setView('Conversations');
              setReviewing(reference);
            }}
          />
        )}
      </main>
      <footer class="ac-foot">
        <Orb size={18} />
        <span>askdare admin console · nothing here is stored in your browser</span>
      </footer>
    </div>
  );
}

function App() {
  const [session, setSession] = useState<SessionView>();
  const [notice, setNotice] = useState<string>();
  useEffect(
    () =>
      whenSignedOut(() => {
        stopLive?.(true);
        forgetDoctorRun();
        setNotice('Your session has ended. Sign in again to carry on.');
        setSession(undefined);
      }),
    [],
  );
  return session ? (
    <Console
      session={session}
      onSignOut={() => {
        // Before the token goes: the chunk says with it that this tab no longer takes chats.
        stopLive?.(false);
        setToken(undefined);
        forgetDoctorRun();
        setNotice('You’re signed out.');
        setSession(undefined);
      }}
    />
  ) : (
    <SignIn
      notice={notice}
      onSignedIn={(signedIn) => {
        setNotice(undefined);
        setSession(signedIn);
      }}
    />
  );
}

if (root) render(<App />, root);
