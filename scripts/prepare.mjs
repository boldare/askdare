// pnpm install's prepare step: the git hooks where this is a git checkout (hosts such as Vercel
// may build without .git, where `lefthook install` fails), then the widget assets the core
// package inlines. A checkout whose core.hooksPath is already set keeps its hooks: another tool
// owns them (claude-rollout's clones, for one), and lefthook refuses to install over them.
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

const repo = join(import.meta.dirname, '..');
const run = (command, args) => execFileSync(command, args, { cwd: repo, stdio: 'inherit' });

function hooksPath() {
  try {
    return execFileSync('git', ['config', '--get', 'core.hooksPath'], {
      cwd: repo,
      encoding: 'utf8',
    }).trim();
  } catch {
    return '';
  }
}

if (existsSync(join(repo, '.git'))) {
  const path = hooksPath();
  if (path === '') run('lefthook', ['install']);
  else console.log(`prepare: core.hooksPath is ${path}, so lefthook's hooks are not installed.`);
}
run('pnpm', ['--filter', '@boldare/askdare', 'run', 'build:assets']);
