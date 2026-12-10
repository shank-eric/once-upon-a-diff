/*
 * The keys a thing is called by, one function for each: a repo, a PR, a branch, a story and the folder its state is kept in,
 * the board's work keys, an agent, a run and an implicit card. Every store, the board and the extension build and read these through here, so
 * a key has one spelling. Pure, so the engine, the board and the extension share it. Each function returns exactly what the
 * code that built the key inline returned, because the keys are on disk (builds.json, the state/ folders, stories.json,
 * the cursors and listeners files) and in the extension's storage: a change to one is a migration.
 *
 * What is NOT here: git remote parsing (foundation/repos.ts, it runs git), the lane keys (lane-key.ts, a lane may not be a
 * repo) and the minting of a fresh id (foundation/new-ids.ts, it needs random bytes).
 */

/**
 * Repo keys that are a typo of another repo, by lower-cased key, and the repo each reads as. Only the reading changes: a row
 * on disk keeps the spelling it was written with, and `once-upon doctor` still warns on it. The pairs are the `repo_aliases`
 * setting in config.json (an object of from to), which foundation's settings read and hand to `setRepoAliases`; with none
 * set, no repo is aliased.
 */
let repoAliases = new Map<string, string>();

/** Sets the aliases (from to), replacing the last ones: keys are lower-cased, and an entry that is not a string pair is dropped. */
export function setRepoAliases(aliases: unknown): void {
  const pairs =
    aliases && typeof aliases === 'object' && !Array.isArray(aliases)
      ? Object.entries(aliases)
      : [];
  repoAliases = new Map(
    pairs
      .filter(([from, target]) => from && typeof target === 'string' && target)
      .map(([from, target]) => [from.toLowerCase(), target as string]),
  );
}

/** The repo a typo reads as (lower-case), or null when `repo` is not a named typo. */
export const repoAlias = (repo: string | null | undefined): string | null =>
  repoAliases.get((repo ?? '').toLowerCase()) ?? null;

/** The repo as the board and the cards name it: the repo it reads as when it is a named typo, else as given. */
export const canonicalRepo = <T extends string | null | undefined>(repo: T): T =>
  (repoAlias(repo) as T | null) ?? repo;

/**
 * A repo as a lookup key: lower-cased, since GitHub's owner and repo names compare without case, and a named typo reads as
 * the repo it is a typo of. Null reads as none ('').
 */
export const repoKey = (repo: string | null | undefined): string =>
  repoAlias(repo) ?? (repo ?? '').toLowerCase();

/** Whether two repos (owner/name) are the same one. False when either is empty. */
export const sameRepo = (first: unknown, second: unknown): boolean =>
  !!first && !!second && repoKey(String(first)) === repoKey(String(second));

/** The PR key stories and drafts are stored under and the builds file is keyed by: "owner/repo#12", lower-cased. */
export const prKey = (repo: string, number: number | string): string =>
  `${canonicalRepo(repo)}#${number}`.toLowerCase();

/** A branch of a repo, as a lookup key: the repo lower-cased, the branch as it is. */
export const branchKey = (repo: string | null | undefined, branch: string): string =>
  `${repoKey(repo)}@${branch}`;

/** What every `prKey` or `branchKey` of a repo starts with, to find a repo's keys in a map. */
export const prKeyPrefix = (repo: string | null | undefined): string => `${repoKey(repo)}#`;
export const branchKeyPrefix = (repo: string | null | undefined): string => `${repoKey(repo)}@`;

/** What the board's works are keyed by: a PR, a local story and a branch with no PR. */
export const prWorkKey = (repo: string, number: number | string): string =>
  `pr:${repoKey(repo)}#${number}`;
export const storyWorkKey = (id: string): string => `story:${id}`;
export const branchWorkKey = (repo: string, branch: string): string =>
  `branch:${branchKey(repo, branch)}`;

/** A local story's key in the builds file (a PR story's is its `prKey`). */
export const storyBuildKey = (id: string): string => `story:${id}`;

/** A story's id from text: anything but letters, digits, `.`, `_` and `-` becomes a dash, trimmed, at most 100 characters. */
export const slug = (text: string): string =>
  String(text)
    .replace(/[^A-Za-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 100);

/**
 * The id `once-upon publish` gives a PR's story: the repo as GitHub's page URL spells it (the case is kept, so a PR's id is the
 * same on every rebuild), dashed, and the number. Callers look a story up by repo and number first and mint this only for a
 * PR with no story.
 */
export const storyIdForPr = (repo: string, number: number | string): string =>
  slug(`${repo.replace('/', '-')}-${number}`);

/** The folder under state/ that holds a PR's per-PR files (what has been read, the drafts), lower-cased: "pr-owner-repo-12". */
export const stateKeyForPr = (repo: string, number: number | string): string =>
  `pr-${canonicalRepo(repo).replace('/', '-')}-${number}`.toLowerCase();

/** The name of a repo's listener (a cursor and a listener file, `repo-owner-name`), as `once-upon wait --repo` gives it. */
export const repoListenerName = (repo: string): string =>
  `repo-${String(canonicalRepo(repo)).toLowerCase().replace('/', '-')}`;

/** The key, and file name, of a queued Start listening (pending-listen/<key>.json): `story-<id>` for one story's, else the repo listener's name. */
export const pendingListenKey = (target: { repo: string | null; story: string | null }): string =>
  target.story ? `story-${target.story}` : repoListenerName(target.repo as string);

/** The name of a repo's parts file under parts/, `owner-name.json`. */
export const partsFileName = (repo: string): string =>
  `${canonicalRepo(repo).toLowerCase().replace(/\//g, '-')}.json`;

/** The PR a story id, `owner/name#N` or a PR URL names: {repo, number} with both as typed, else null. */
export function parsePrRef(text: string): { repo: string; number: string } | null {
  const hit =
    /github\.com\/([^/\s]+\/[^/\s]+)\/pull\/(\d+)/.exec(text) ||
    /^([^/#\s]+\/[^/#\s]+)#(\d+)$/.exec(text);
  return hit ? { repo: hit[1], number: hit[2] } : null;
}

/** An agent's id: the first 8 characters of its session id, a colon and the name it registered under. */
export const agentId = (sid8: string, name: string): string => `${sid8}:${name}`;

/**
 * A parent session's own run (`agent start --self`) is named `self-` and a fresh suffix, so every run of a session is its own
 * run: no restart carries the earlier card over, and a claim on the name is that run's. The prefix is what marks it.
 */
export const SELF_PREFIX = 'self-';

/** Whether a run name is a parent session's own (`agent start --self`). */
export const isSelfName = (name: string | null | undefined): boolean =>
  !!name && name.startsWith(SELF_PREFIX);

/** An agent's card on the board. */
export const agentWorkKey = (sid8: string, name: string): string => `agent:${agentId(sid8, name)}`;

/** Whether a card id is an old run's implicit card (`ic_`, minted before stored cards; an adopted one keeps its `ic_` id, so this says where it began, not whether it is in the backlog). */
export const isImplicitCard = (id: string | null | undefined): boolean =>
  !!id && id.startsWith('ic_');

/** A run's id as `agent start` mints it: `r_` and 10 hex digits. A review draft's id is `r_` too, but longer. */
export const RUN_ID_RE = /^r_[0-9a-f]{10}$/;

/**
 * Why a repo someone typed is probably wrong, or null: it is on none of the `known` repos (the ones this machine already works
 * in), ignoring case. The note names the known repo with the same name under another owner, when there is one. Pure: the caller
 * builds `known` from its files, and a repo it did not type (the checkout's origin) is never asked about. Case is not judged:
 * every key compares by `repoKey`, and a known repo's spelling is not always known.
 */
export function repoProblem(
  typed: string | null | undefined,
  known: Iterable<string>,
): string | null {
  const repo = (typed ?? '').trim();
  if (!repo) {
    return null;
  }
  const all = [...known];
  // a named typo reads as its repo everywhere, but a repo someone typed that way is still asked about
  const typo = repoAlias(repo);
  if (typo) {
    return `repo ${repo} is on none of the repos this machine works in; did you mean ${typo}?`;
  }
  if (all.some((one) => sameRepo(one, repo))) {
    return null;
  }
  const name = repo.slice(repo.indexOf('/') + 1).toLowerCase();
  const alike = new Map<string, string>();
  for (const one of all) {
    if (one.slice(one.indexOf('/') + 1).toLowerCase() === name && !alike.has(repoKey(one))) {
      alike.set(repoKey(one), canonicalRepo(one));
    }
  }
  return alike.size
    ? `repo ${repo} is on none of the repos this machine works in; did you mean ${[...alike.values()].join(' or ')}?`
    : `repo ${repo} is on none of the repos this machine works in (checkouts, PRs, cards)`;
}
