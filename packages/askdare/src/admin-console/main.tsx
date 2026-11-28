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
import { BoldareLogo, Orb } from './marks';
import { Playground } from './playground';
import { SignIn } from './sign-in';
import type { ConfigView } from './types';
import { describeError, ErrorNotice, Icon, type IconName, Spinner } from './ui';
import './console.css';

const root = document.getElementById('askdare-console');
const [dashboardScript, dashboardStyle] = (root?.dataset['dashboard'] ?? '').split(' ');

const VIEWS = ['Bots', 'Doctor', 'Playground', 'Conversations', 'Dashboard'] as const;
type View = (typeof VIEWS)[number];
const VIEW_ICONS: Readonly<Record<View, IconName>> = {
  Bots: 'bots',
  Doctor: 'doctor',
  Playground: 'chat',
  Conversations: 'inbox',
  Dashboard: 'chart',
};

function intro(view: View, config: ConfigView): ComponentChildren {
  switch (view) {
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
    case 'Conversations':
      return `The last ${config.retentionDays} days in the admin store “${config.store?.name ?? ''}”.${
        config.store?.transcripts
          ? ''
          : ' Transcripts are off (admin.transcripts), so a review shows what the conversation store still holds.'
      }`;
    case 'Dashboard':
      return 'Cost, ratings, unanswered questions, leads and handoffs over time.';
  }
}

function Console(props: { readonly onSignOut: () => void }) {
  const [config, setConfig] = useState<ConfigView>();
  const [view, setView] = useState<View>('Bots');
  const [reviewing, setReviewing] = useState<string>();
  const [error, setError] = useState<string>();
  const heading = useRef<HTMLHeadingElement>(null);
  const moved = useRef(false);
  useEffect(() => {
    call<ConfigView>('config')
      .then(setConfig)
      .catch((failure: unknown) => setError(describeError(failure)));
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
  const views = VIEWS.filter(
    (name) =>
      (name !== 'Conversations' || config?.store) && (name !== 'Dashboard' || dashboardScript),
  );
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
            {view}
          </h1>
          {config && <p class="ac-lead">{intro(view, config)}</p>}
        </header>
        {error && <ErrorNotice>{error}</ErrorNotice>}
        {!config && !error && <Spinner label="Loading the configuration…" />}
        {config && view === 'Bots' && <Bots config={config} />}
        {config && view === 'Doctor' && <Doctor bots={config.bots} />}
        {config && view === 'Playground' && <Playground bots={config.bots} />}
        {config && view === 'Conversations' && (
          <Conversations retentionDays={config.retentionDays} reviewing={reviewing} />
        )}
        {view === 'Dashboard' && dashboardScript && dashboardStyle && (
          <Dashboard
            script={dashboardScript}
            style={dashboardStyle}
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
  const [signedIn, setSignedIn] = useState(false);
  const [notice, setNotice] = useState<string>();
  useEffect(
    () =>
      whenSignedOut(() => {
        forgetDoctorRun();
        setNotice('Your session has ended. Sign in again to carry on.');
        setSignedIn(false);
      }),
    [],
  );
  return signedIn ? (
    <Console
      onSignOut={() => {
        setToken(undefined);
        forgetDoctorRun();
        setNotice('You’re signed out.');
        setSignedIn(false);
      }}
    />
  ) : (
    <SignIn
      notice={notice}
      onSignedIn={() => {
        setNotice(undefined);
        setSignedIn(true);
      }}
    />
  );
}

if (root) render(<App />, root);
