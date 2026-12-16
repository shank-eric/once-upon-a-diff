import { sameRepo } from '@once-upon-a-diff/terms/ids';
import { baseName } from '@once-upon-a-diff/terms/text';

const SEGMENT_RE = /^[A-Za-z0-9_.-]+$/;
/** github.com and its subdomains (`ssh.github.com`, an ssh alias like `work.github.com`), never `github.example.com`. */
const isGitHubHost = (host: string): boolean =>
  host === 'github.com' || host.endsWith('.github.com');
const isAzureHost = (host: string): boolean =>
  host === 'dev.azure.com' || host.endsWith('.dev.azure.com') || host.endsWith('.visualstudio.com');

export interface Remote {
  /** Lowercased, with no user or port. */
  host: string;
  /** Everything before the last path segment: `group/sub` or Azure DevOps `org/project` stay whole. */
  owner: string;
  name: string;
}

function splitRemote(
  text: string,
): { authority: string; repoPath: string; scpForm: boolean } | null {
  const scheme = /^([A-Za-z][A-Za-z0-9+.-]*):\/\/([^/]*)(\/.*)?$/.exec(text);
  if (scheme) {
    return scheme[1].toLowerCase() === 'file'
      ? null
      : { authority: scheme[2], repoPath: scheme[3] || '', scpForm: false };
  }
  const scp = /^([^/:\s]+):(?!\/\/)(.*)$/.exec(text);
  return scp ? { authority: scp[1], repoPath: scp[2], scpForm: true } : null;
}

function hostOf(authority: string, scpForm: boolean): string | null {
  const host = authority.replace(/^.*@/, '').replace(/:\d*$/, '').toLowerCase();
  // two characters at least: a drive letter (`C:/x/y`) is not a scp host
  // an underscore only appears in an ssh-config alias (`git@github_work:o/n`), which is never GitHub
  const isName = (scpForm ? /^[a-z0-9._-]+$/ : /^[a-z0-9.-]+$/).test(host);
  return host.length < 2 || !isName ? null : host;
}

function repoSegments(host: string, repoPath: string): string[] | null {
  const parts = repoPath
    .replace(/\/+$/, '')
    .replace(/\.git$/, '')
    .split('/')
    .filter(Boolean);
  if (host.endsWith('dev.azure.com') && parts[0] === 'v3') {
    parts.shift();
  }
  const marker = parts.indexOf('_git');
  if (marker >= 0 && isAzureHost(host)) {
    parts.splice(marker, 1);
  }
  return parts.length < 2 || !parts.every((part) => SEGMENT_RE.test(part)) ? null : parts;
}

/**
 * Where a remote URL points, on any host: https (user:token@, port), `ssh://` (user, port) or scp-style
 * `git@host:path`. Azure DevOps' `_git` (https) and `v3` (ssh) markers are dropped, so both forms of one repo agree.
 * Local paths and `file:` URLs give null. This does not say the host is GitHub: `repoOfRemote` does, and every caller
 * that reaches `gh` or builds a github.com URL goes through that.
 */
export function parseRemote(url: string | null | undefined): Remote | null {
  const split = splitRemote(String(url || '').trim());
  const host = split && hostOf(split.authority, split.scpForm);
  const parts = split && host ? repoSegments(host, split.repoPath) : null;
  if (!host || !parts) {
    return null;
  }
  return { host, owner: parts.slice(0, -1).join('/'), name: parts[parts.length - 1] };
}

/**
 * owner/name from a GitHub remote URL (https or ssh), else null: a GitHub Enterprise, GitLab or Azure DevOps origin is
 * null here on purpose. The result goes to `gh`, to github.com URLs and into repo keys that become them.
 */
export function repoOfRemote(url: string | null | undefined): string | null {
  const remote = parseRemote(url);
  return remote && isGitHubHost(remote.host) && !remote.owner.includes('/')
    ? `${remote.owner}/${remote.name}`
    : null;
}

/**
 * Whether a remote URL, on any host, is the repo `repo` (owner/name) names. The last owner segment counts as the owner
 * (`Platform/dashifi` for Azure DevOps), so `acme/widgets` also accepts `group/acme/widgets`. That looseness is
 * deliberate: this only guards a local `git rev-parse` in a checkout the agent was started in, and never reaches gh.
 */
export function remoteNamed(
  url: string | null | undefined,
  repo: string | null | undefined,
): boolean {
  const remote = parseRemote(url);
  if (!remote || !repo) {
    return false;
  }
  const owners = [remote.owner, baseName(remote.owner)];
  return owners.some((owner) => sameRepo(`${owner}/${remote.name}`, repo));
}
