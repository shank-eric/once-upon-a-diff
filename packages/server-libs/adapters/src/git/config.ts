import { existsSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';

/** Config text that rewrites a remote url, so a raw `url =` line may differ from what `git remote get-url` answers. */
const REWRITES_URLS = /insteadof/i;
/** A line of a config's `include`/`includeIf` section that names a file. */
const INCLUDE_PATH = /^\s*path\s*=\s*"?([^"\n]+?)"?\s*$/gm;

/** A config file's text with the files it includes (conditions not weighed: all of them), or '' when it can't be read. */
function configText(file: string, depth = 0): string {
  let text = '';
  try {
    text = readFileSync(file, 'utf8');
  } catch {
    return '';
  }
  const parts = [text];
  if (depth < 5 && /^\s*\[\s*include/im.test(text)) {
    for (const [, target] of text.matchAll(INCLUDE_PATH)) {
      const full = target.startsWith('~/')
        ? path.join(process.env.HOME ?? '', target.slice(2))
        : path.resolve(path.dirname(file), target);
      parts.push(configText(full, depth + 1));
    }
  }
  return parts.join('\n');
}

/** The user-level and system config files git reads besides a checkout's own. */
function outerConfigs(): string[] {
  const home = process.env.HOME ?? '';
  const xdg = process.env.XDG_CONFIG_HOME || path.join(home, '.config');
  return [
    path.join(home, '.gitconfig'),
    path.join(xdg, 'git', 'config'),
    '/etc/gitconfig',
    '/opt/homebrew/etc/gitconfig',
    '/usr/local/etc/gitconfig',
  ];
}

/** Null unless sure to match `git remote get-url origin` (no insteadOf, include or quoted value); else the caller uses git. */
export function originUrlFromConfig(dir: string): string | null {
  if (Object.keys(process.env).some((key) => /^GIT_(CONFIG|DIR)/.test(key))) {
    return null;
  }
  try {
    const gitDir = resolvedGitDir(dir);
    if (!gitDir || existsSync(path.join(gitDir, 'config.worktree'))) {
      return null;
    }
    const config = readFileSync(path.join(sharedGitDir(gitDir), 'config'), 'utf8');
    return rewritesUrls(config) ? null : originUrlOf(config);
  } catch {
    return null;
  }
}

function resolvedGitDir(dir: string): string | null {
  const gitDir = path.join(dir, '.git');
  if (!statSync(gitDir).isFile()) {
    return gitDir;
  }
  const pointer = /^gitdir:\s*(.+)$/m.exec(readFileSync(gitDir, 'utf8'))?.[1]?.trim();
  return pointer ? path.resolve(dir, pointer) : null;
}

function sharedGitDir(gitDir: string): string {
  const common = path.join(gitDir, 'commondir');
  return existsSync(common) ? path.resolve(gitDir, readFileSync(common, 'utf8').trim()) : gitDir;
}

function rewritesUrls(config: string): boolean {
  const hasInclude = /^\s*\[\s*include/im.test(config);
  return (
    hasInclude ||
    [config, ...outerConfigs().map((file) => configText(file))].some((text) =>
      REWRITES_URLS.test(text),
    )
  );
}

function originUrlOf(config: string): string | null {
  const origin = /\[remote "origin"\]([^[]*)/.exec(config)?.[1] ?? '';
  if (/^\s*url\s*=\s*$/m.test(origin)) {
    return null;
  }
  return /^\s*url\s*=\s*([^\s"'#;\\]+)\s*$/m.exec(origin)?.[1] ?? null;
}
