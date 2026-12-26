#!/usr/bin/env node
import { createRequire } from 'node:module';
import { parseArgs } from 'node:util';
import { isBasePath } from '../base-path';
import { AddUiError, addUi } from './add-ui';
import { doctor, isLocal } from './doctor';
import { EVAL_USAGE, evalCommand } from './eval';
import { InitError, init } from './init';
import { KB_USAGE, kbSync } from './kb-sync';
import { MIGRATE_SUBJECT, MIGRATE_USAGE, migrateConversations } from './migrate';
import { UsageError } from './usage';

const USAGE = `Usage: npx @boldare/askdare <command> [options]

Commands:
  init               Add askdare to the Next.js app in this folder: a route, a bot
                     config, .env.local and the chat script. Never overwrites files.
    --bot <id>         Bot ID (default: support)
    --model <id>       OpenAI model to put in .env.local as ASKDARE_MODEL

  doctor             Check the project, its environment and the running app: the
                     OpenAI key, models, vector store, permissions and headers.
    --url <url>        Where the app runs (default: http://localhost:3000)
    --base-path <p>    Path of the askdare route (default: /api/chat)
    --env-file <path>  Read CHAT_SECRET and the rest from this file
                       (default: .env.development.local, .env.local,
                       .env.development and .env, as next dev reads them)
    --origin <url>     Check that this site may embed the chat (the bot's
                       security.allowedOrigins), e.g. https://www.example.com

  add ui             Copy the chat's default look (React components and their
                     stylesheet) into the app, to change it freely. Never
                     overwrites files. For the chat inside a page: docs/react.md
    --dir <folder>     Where to put it (default: components/askdare, under src/
                       if the app has one)

  eval               Run the app's test cases (evals/*.eval.json) against the
                     running app and compare them with the committed baseline.
                     See: npx @boldare/askdare eval --help

  kb sync <folder>   Make an OpenAI vector store, or your own knowledge index
                     (--index), mirror a folder of documents.
                     See: npx @boldare/askdare kb sync --help

  migrate conversations
                     Copy conversations from OpenAI into your own Postgres store,
                     and delete the originals at OpenAI on request.
                     See: npx @boldare/askdare migrate conversations --help

  -v, --version      Show the installed version
  -h, --help         Show this help
`;

/** The package's own version: the CLI ships next to its package.json (dist/cli.js). */
function version(): string {
  return (createRequire(import.meta.url)('../package.json') as { version: string }).version;
}

async function runInit(args: readonly string[]): Promise<number> {
  const { values } = parseArgs({
    args: [...args],
    options: {
      bot: { type: 'string', default: 'support' },
      model: { type: 'string' },
      help: { type: 'boolean', short: 'h', default: false },
    },
  });
  if (values.help) {
    console.log(USAGE);
    return 0;
  }
  try {
    await init({
      root: process.cwd(),
      botId: values.bot,
      model: values.model,
      print: (line) => console.log(line),
    });
  } catch (error) {
    if (error instanceof InitError) {
      console.error(`askdare init: ${error.message}`);
      return 1;
    }
    throw error;
  }
  return 0;
}

async function runAddUi(args: readonly string[]): Promise<number> {
  const { values } = parseArgs({
    args: [...args],
    options: {
      dir: { type: 'string' },
      help: { type: 'boolean', short: 'h', default: false },
    },
  });
  if (values.help) {
    console.log(USAGE);
    return 0;
  }
  try {
    await addUi({ root: process.cwd(), dir: values.dir, print: (line) => console.log(line) });
  } catch (error) {
    if (error instanceof AddUiError) {
      console.error(`askdare add ui: ${error.message}`);
      return 1;
    }
    throw error;
  }
  return 0;
}

async function runDoctor(args: readonly string[]): Promise<number> {
  const { values } = parseArgs({
    args: [...args],
    options: {
      url: { type: 'string', default: 'http://localhost:3000' },
      'base-path': { type: 'string', default: '/api/chat' },
      'env-file': { type: 'string' },
      origin: { type: 'string' },
      help: { type: 'boolean', short: 'h', default: false },
    },
  });
  if (values.help) {
    console.log(USAGE);
    return 0;
  }
  let target: URL;
  try {
    target = new URL(values.url);
  } catch {
    throw new UsageError('--url must be a URL such as https://your-app.example.com.');
  }
  if (target.protocol !== 'https:' && !(target.protocol === 'http:' && isLocal(values.url))) {
    // The doctor token is signed with CHAT_SECRET; it must not cross the network in the clear.
    throw new UsageError('--url must use https (plain http only for localhost).');
  }
  if (!isBasePath(values['base-path'])) {
    throw new UsageError('--base-path must look like /api/chat.');
  }
  let origin: string | undefined;
  if (values.origin !== undefined) {
    try {
      origin = new URL(values.origin).origin;
    } catch {
      throw new UsageError('--origin must be a URL such as https://www.example.com.');
    }
  }
  const failures = await doctor({
    root: process.cwd(),
    url: values.url,
    basePath: values['base-path'],
    envFile: values['env-file'],
    origin,
    print: (line) => console.log(line),
  });
  return failures > 0 ? 1 : 0;
}

/** `askdare eval`: its own exit codes, 2 for anything that kept the run from finishing. */
async function runEval(args: readonly string[]): Promise<number> {
  const controller = new AbortController();
  // Ctrl-C stops the run and reports what finished; a second one quits at once.
  const interrupt = () => {
    controller.abort();
    process.once('SIGINT', () => process.exit(130));
  };
  process.once('SIGINT', interrupt);
  try {
    // The version only labels the JSON report: unknown when run from the sources.
    let label: string | undefined;
    try {
      label = version();
    } catch {
      label = undefined;
    }
    return await evalCommand(args, { signal: controller.signal, version: label });
  } catch (error) {
    console.error(`askdare eval: ${error instanceof Error ? error.message : String(error)}`);
    return 2;
  } finally {
    process.off('SIGINT', interrupt);
  }
}

/** `askdare migrate conversations`, which Ctrl-C stops after reporting what finished. */
async function runMigrate(args: readonly string[]): Promise<number> {
  const controller = new AbortController();
  const interrupt = () => {
    controller.abort();
    process.once('SIGINT', () => process.exit(130));
  };
  process.once('SIGINT', interrupt);
  const terminal = process.stdin.isTTY === true && process.stdout.isTTY === true;
  try {
    return await migrateConversations(args, {
      signal: controller.signal,
      stdin: async () => {
        const chunks: Buffer[] = [];
        for await (const chunk of process.stdin) chunks.push(Buffer.from(chunk));
        return Buffer.concat(chunks).toString('utf8');
      },
      ...(terminal
        ? {
            confirm: async (question: string) => {
              const { createInterface } = await import('node:readline/promises');
              const prompt = createInterface({ input: process.stdin, output: process.stdout });
              try {
                return /^y(es)?$/i.test((await prompt.question(`${question} `)).trim());
              } finally {
                prompt.close();
              }
            },
          }
        : {}),
    });
  } finally {
    process.off('SIGINT', interrupt);
  }
}

async function main(argv: readonly string[]): Promise<number> {
  const [command, ...rest] = argv;
  if (command === 'init') return runInit(rest);
  if (command === 'doctor') return runDoctor(rest);
  if (command === 'eval') return runEval(rest);
  if (command === 'add' && rest[0] === 'ui') return runAddUi(rest.slice(1));
  if (command === 'kb' && rest[0] === 'sync') return kbSync(rest.slice(1));
  if (command === 'migrate' && rest[0] === 'conversations') return runMigrate(rest.slice(1));
  if (command === 'migrate') throw new UsageError(MIGRATE_SUBJECT);
  if (command === '-v' || command === '--version') {
    console.log(version());
    return 0;
  }
  if (command === undefined || command === '-h' || command === '--help') {
    console.log(USAGE);
    return 0;
  }
  throw new UsageError(`Unknown command "${argv.join(' ')}".`);
}

main(process.argv.slice(2)).then(
  (code) => {
    process.exitCode = code;
  },
  (error: unknown) => {
    const parseError = (error as { code?: unknown }).code?.toString().startsWith('ERR_PARSE_ARGS');
    if (error instanceof UsageError || parseError) {
      const usages: Readonly<Record<string, string>> = {
        kb: KB_USAGE,
        eval: EVAL_USAGE,
        migrate: MIGRATE_USAGE,
      };
      const command = process.argv[2] ?? '';
      // Own keys only: `constructor` and the like would name Object's members.
      const usage = (Object.hasOwn(usages, command) ? usages[command] : undefined) ?? USAGE;
      console.error(`${(error as Error).message}\n\n${usage}`);
    } else console.error(`askdare: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  },
);
