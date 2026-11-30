/** @jsxImportSource preact */
/**
 * "Draft a test case" from a 👎 answer (ADR-0035, decision 2): the case file the page built, with
 * its placeholders highlighted, to copy or download. The rating's comment and the rated answer are
 * shown beside it for the person writing `expect`, and are never part of it. Nothing is stored or
 * sent: the draft lives in this dialog until it closes.
 */
import { useEffect, useRef, useState } from 'preact/hooks';
import { type DraftTurn, draftCase, PLACEHOLDER, type ScrubKind } from './draft';
import { Icon, Markdown } from './ui';

/** Each placeholder's kind, as one and as several. */
const KINDS: Readonly<Record<ScrubKind, readonly [string, string]>> = {
  email: ['email address', 'email addresses'],
  phone: ['phone number', 'phone numbers'],
  url: ['URL with a query', 'URLs with a query'],
  number: ['long number', 'long numbers'],
  name: ['name', 'names'],
  user: ['user ID', 'user IDs'],
};

/** The JSON as text, each placeholder in a `<mark>` for the person to check. */
function Highlighted(props: { readonly text: string }) {
  const parts: (string | preact.JSX.Element)[] = [];
  let last = 0;
  for (const match of props.text.matchAll(PLACEHOLDER)) {
    parts.push(props.text.slice(last, match.index), <mark key={match.index}>{match[0]}</mark>);
    last = match.index + match[0].length;
  }
  parts.push(props.text.slice(last));
  return <>{parts}</>;
}

export interface DraftSource {
  readonly bot: string;
  readonly language: string;
  /** The bot's language is `auto`: the conversation's own isn't stored. */
  readonly guessedLanguage: boolean;
  /** The visitor's turns up to the rated answer, oldest first. */
  readonly turns: readonly DraftTurn[];
  readonly answer: string;
  readonly comment?: string | undefined;
  /** The visitor was signed in: their identity isn't stored, so the page can't scrub it. */
  readonly signedIn: boolean;
}

export function DraftDialog(props: { readonly source: DraftSource; readonly onClose: () => void }) {
  const { source } = props;
  const dialog = useRef<HTMLDialogElement>(null);
  const [copied, setCopied] = useState<boolean>();
  // Built once per opened draft: the review re-renders, and the ID carries the time.
  const [draft] = useState(() =>
    draftCase({ bot: source.bot, language: source.language, turns: source.turns }),
  );
  const json = `${JSON.stringify(draft.file, null, 2)}\n`;
  useEffect(() => {
    const element = dialog.current;
    if (element && !element.open) element.showModal();
  }, []);
  const copy = (): void => {
    // No Clipboard API outside a secure context: said, as a refused copy is.
    (navigator.clipboard?.writeText(json) ?? Promise.reject(new Error('No clipboard'))).then(
      () => setCopied(true),
      () => setCopied(false),
    );
  };
  const download = (): void => {
    const url = URL.createObjectURL(new Blob([json], { type: 'application/json' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = `${source.bot}-draft.eval.json`;
    link.click();
    // After the click has started the download.
    setTimeout(() => URL.revokeObjectURL(url), 1_000);
  };
  const replaced = [...draft.replaced].map(
    ([kind, count]) => `${count} ${KINDS[kind][count === 1 ? 0 : 1]}`,
  );
  return (
    <dialog
      ref={dialog}
      class="ac-dialog ac-dialog-wide"
      aria-labelledby="ac-draft-title"
      onClose={props.onClose}
    >
      <h2 id="ac-draft-title">Draft a test case</h2>
      <p>
        The visitor’s turns up to the rated answer, as a case file for <code>evals/</code>. Write
        what the answer should have done in <code>expect</code>, check every highlighted
        placeholder, then remove <code>"draft": true</code>: <code>askdare eval</code> refuses the
        file until you do. Nothing here is stored or sent.
      </p>
      <div class="ac-draft">
        <section aria-label="The draft">
          <pre class="ac-pre ac-code">
            <Highlighted text={json} />
          </pre>
          <ul class="ac-draft-notes">
            <li>
              {replaced.length > 0
                ? `Replaced: ${replaced.join(', ')}.`
                : 'No email, phone number, URL with a query or long number was found.'}{' '}
              Names, addresses and other details in the visitor’s words are yours to find.
            </li>
            {source.signedIn && (
              <li>
                The visitor was signed in. askdare keeps no identity with a conversation, so check
                for their name, account or order details yourself.
              </li>
            )}
            {source.guessedLanguage && (
              <li>
                The bot picks its language per visitor and the conversation’s isn’t stored: check{' '}
                <code>language</code>.
              </li>
            )}
            {draft.attachments > 0 && (
              <li>
                {draft.attachments} turn{draft.attachments === 1 ? ' had a file' : 's had files'}{' '}
                attached. A case can’t carry files; turns that were only a file are left out.
              </li>
            )}
            {draft.cut > 0 && (
              <li>A case holds at most 20 turns: the first {draft.cut} are left out.</li>
            )}
          </ul>
        </section>
        <section class="ac-draft-ref" aria-label="For reference, not in the draft">
          <p class="ac-meta">For reference, not in the draft</p>
          {source.comment && (
            <>
              <p class="ac-meta">The visitor’s comment</p>
              <blockquote>{source.comment}</blockquote>
            </>
          )}
          <p class="ac-meta">The answer rated 👎</p>
          <div class="ac-bubble ac-md">
            {source.answer ? (
              <Markdown text={source.answer} />
            ) : (
              <span class="ac-none">No answer</span>
            )}
          </div>
        </section>
      </div>
      <div class="ac-dialog-actions">
        <span role="status" class="ac-muted">
          {copied === true ? 'Copied.' : copied === false ? 'Couldn’t copy: download it.' : ''}
        </span>
        <button type="button" class="ac-btn ac-ghost" onClick={() => dialog.current?.close()}>
          Close
        </button>
        <button type="button" class="ac-btn ac-ghost" onClick={download}>
          <Icon name="down" />
          Download
        </button>
        <button type="button" class="ac-btn ac-primary" onClick={copy}>
          <Icon name="doc" />
          Copy
        </button>
      </div>
    </dialog>
  );
}
