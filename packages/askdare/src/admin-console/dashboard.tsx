/** @jsxImportSource preact */
/**
 * The stage 2 dashboard (`@boldare/askdare-admin`, ADR-0032 decision 9): a classic script that sets
 * `globalThis.askdareAdminDashboard` and dispatches `askdare-admin-dashboard`. Its `host.call`
 * reaches its handlers through this session and rejects with an `Error` whose message is the code.
 */
import { useEffect, useRef, useState } from 'preact/hooks';
import { API, ConsoleError, call } from './api';
import { ErrorNotice, Spinner } from './ui';

/** What `@boldare/askdare-admin`'s script sets on `globalThis` once it has run. */
interface DashboardModule {
  mount(element: HTMLElement, host: DashboardHost): (() => void) | undefined;
}
interface DashboardHost {
  call(action: string, input: unknown): Promise<unknown>;
  review(reference: string): void;
  /** So the dashboard hides what the role can't use (ADR-0034); the server refuses it anyway. */
  readonly role: string;
  /** The bots in scope; absent for every bot. */
  readonly bots?: readonly string[] | undefined;
}
const DASHBOARD_EVENT = 'askdare-admin-dashboard';
const ADMIN = API.replace(/\/api$/, '');
const loadedDashboard = (): DashboardModule | undefined =>
  (globalThis as { askdareAdminDashboard?: DashboardModule }).askdareAdminDashboard;

export function Dashboard(props: {
  readonly script: string;
  readonly style: string;
  readonly onReview: (reference: string) => void;
  readonly role: string;
  readonly bots?: readonly string[] | undefined;
}) {
  const host = useRef<HTMLDivElement>(null);
  const [error, setError] = useState<string>();
  const [mounted, setMounted] = useState(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: mounted once per visit of the view
  useEffect(() => {
    if (!host.current) return;
    let unmount: (() => void) | undefined;
    let left = false;
    const mount = (): void => {
      const dashboard = loadedDashboard();
      if (left || !host.current || !dashboard) return;
      try {
        unmount = dashboard.mount(host.current, {
          call: (action, input) =>
            call(`dashboard/${action}`, input).catch((failure: unknown) => {
              throw new Error(failure instanceof ConsoleError ? failure.code : 'internal_error');
            }),
          review: props.onReview,
          role: props.role,
          ...(props.bots ? { bots: props.bots } : {}),
        });
        setMounted(true);
      } catch {
        setError('The dashboard failed to start. The browser console says why.');
      }
    };
    if (!document.querySelector('link[data-askdare-dashboard]')) {
      const link = document.createElement('link');
      link.rel = 'stylesheet';
      link.href = `${ADMIN}/${props.style}`;
      link.dataset['askdareDashboard'] = '';
      document.head.append(link);
    }
    if (loadedDashboard()) mount();
    else {
      addEventListener(DASHBOARD_EVENT, mount, { once: true });
      if (!document.querySelector('script[data-askdare-dashboard]')) {
        const script = document.createElement('script');
        script.src = `${ADMIN}/${props.script}`;
        script.dataset['askdareDashboard'] = '';
        script.onerror = () => setError('The dashboard could not be loaded. Reload the page.');
        document.head.append(script);
      }
    }
    return () => {
      left = true;
      removeEventListener(DASHBOARD_EVENT, mount);
      unmount?.();
    };
  }, []);
  return (
    <div class="ac-dashboard">
      {error && <ErrorNotice>{error}</ErrorNotice>}
      {!mounted && !error && <Spinner label="Loading the dashboard…" />}
      <div ref={host} />
    </div>
  );
}
