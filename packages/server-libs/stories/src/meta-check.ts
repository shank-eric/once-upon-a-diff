import path from 'node:path';
import type { StoryMeta } from './types.ts';
import { BACKLOG_ID_RE, FULL_SHA_RE } from '@once-upon-a-diff/terms/patterns';
import { inCheckout, realPathOf } from './placement.ts';
import { homeDir } from '@once-upon-a-diff/foundation/settings';

const STORY_KINDS = ['github', 'local'];

/**
 * A ref or branch a meta.json may name: what git allows in a ref name or a revision like `HEAD~1` (letters, digits and
 * `. _ / + - ~ ^ @`) and nothing a shell reads specially: no dollar, backtick, quote, backslash, `;`, `&`, `|`, `<`, `>`,
 * parentheses, braces, `*` or space. Not an
 * option (no leading `-`), no `..`, no `@{`, no `//`, and no empty, `.`-led or `.lock`-ended path part.
 */
export const isSafeRef = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length > 0 &&
  value.length <= 255 &&
  /^[A-Za-z0-9._/+~^@-]+$/.test(value) &&
  !value.startsWith('-') &&
  !value.includes('..') &&
  !value.includes('@{') &&
  !value.endsWith('/') &&
  !value.endsWith('.') &&
  value.split('/').every((part) => part !== '' && !part.startsWith('.') && !part.endsWith('.lock'));

/** The meta.json as an object, or null when it is anything else. */
const plainObject = (raw: Partial<StoryMeta> | null | undefined): Partial<StoryMeta> | null =>
  raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : null;

/** Why a story's `kind` is not one of STORY_KINDS, or null. */
const kindProblem = (kind: unknown): string | null =>
  typeof kind === 'string' && STORY_KINDS.includes(kind)
    ? null
    : `kind ${JSON.stringify(kind)} is not one of ${STORY_KINDS.join(', ')}`;

const OID_FIELDS = ['base_oid', 'head_oid', 'told_head_oid', 'told_base_oid'] as const;
const OPTIONAL_REF_FIELDS = ['head_ref', 'branch'] as const;
const REQUIRED_REF_FIELDS = ['base', 'head'] as const;

/** Each oid the meta names that is not a full sha becomes null. */
function dropBadOids(meta: StoryMeta): void {
  for (const field of OID_FIELDS) {
    if (
      meta[field] != null &&
      !(typeof meta[field] === 'string' && FULL_SHA_RE.test(meta[field]))
    ) {
      meta[field] = null;
    }
  }
}

/** Each `head_ref` or `branch` the meta names that is not a safe ref becomes null. */
function dropBadRefs(meta: StoryMeta): void {
  for (const field of OPTIONAL_REF_FIELDS) {
    if (meta[field] != null && !isSafeRef(meta[field])) {
      meta[field] = null;
    }
  }
}

/** A `card` that is not a card id becomes null. */
export const isCardId = (card: unknown): card is string =>
  typeof card === 'string' && BACKLOG_ID_RE.test(card);

function dropBadCard(meta: StoryMeta): void {
  if (meta.card != null && !isCardId(meta.card)) {
    meta.card = null;
  }
}

/** Drops a `base` or `head` that is not a safe ref, and says so. */
function dropRequiredRef(
  meta: StoryMeta,
  field: (typeof REQUIRED_REF_FIELDS)[number],
): string | null {
  if (meta[field] === undefined || isSafeRef(meta[field])) {
    return null;
  }
  delete meta[field];
  return `${field} is not a ref`;
}

/**
 * Why a local story's `repo_path` is not to be trusted (it is dropped), or null: an absolute path, and for a folder in a checkout
 * (a story told before local stories moved into the home) the checkout that holds it. A folder in the home keeps any absolute path.
 */
function repoPathProblem(meta: StoryMeta, dir: string, home: string): string | null {
  if (typeof meta.repo_path !== 'string' || !path.isAbsolute(meta.repo_path)) {
    delete meta.repo_path;
    return 'repo_path is not a folder';
  }
  const held = inCheckout(dir, home);
  const holder = held ? realPathOf(path.dirname(path.dirname(dir))) : null;
  if (held && (!holder || realPathOf(meta.repo_path) !== holder)) {
    delete meta.repo_path;
    return "repo_path is not the checkout that holds the story's folder";
  }
  return null;
}

/** What is wrong with a local story's own fields, in the order they are checked. */
function localProblems(meta: StoryMeta, dir: string, home: string): (string | null)[] {
  return [
    repoPathProblem(meta, dir, home),
    meta.base && meta.head ? null : 'a local story needs base and head',
  ];
}

/**
 * What a meta.json may be trusted to say. A folder in a checkout's .once-upon/ can be overwritten by a branch that tracks
 * files there, so its meta.json is checked before any field reaches git: an oid must be a full sha and a ref or branch
 * must not be an option (either is dropped), `kind` must be one of STORY_KINDS, and a local story's `repo_path` must
 * be the checkout that holds its folder (<repo_path>/.once-upon/<id>; both compared by real path). A story in the
 * bridge's own folder (`home`: told by its path, see placement.ts inCheckout; no branch can write it) keeps whatever
 * checkout it names, as long as it is an absolute path.
 * `meta` is the cleaned copy (bad fields dropped, `repo_path` too when it is not the folder's checkout); `problem` says
 * why the story is not to be served or diffed, null when there is none.
 */
export function checkedMeta(
  dir: string,
  raw: Partial<StoryMeta> | null | undefined,
  home: string = homeDir(),
): { meta: StoryMeta; problem: string | null } {
  const fields = plainObject(raw);
  const kind = fields?.kind || 'github';
  const badKind = kindProblem(kind);
  const meta: StoryMeta = { ...fields, kind: badKind ? 'github' : (kind as StoryMeta['kind']) };
  dropBadOids(meta);
  dropBadRefs(meta);
  dropBadCard(meta);
  // every check runs, since each cleans its fields; the first problem found is the one reported
  const problems = [
    fields ? null : 'meta.json is not an object',
    badKind,
    ...REQUIRED_REF_FIELDS.map((field) => dropRequiredRef(meta, field)),
    ...(meta.kind === 'local' ? localProblems(meta, dir, home) : []),
  ];
  return { meta, problem: problems.find(Boolean) ?? null };
}
