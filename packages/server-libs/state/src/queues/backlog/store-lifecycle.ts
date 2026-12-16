import { CARD_BRANCH_RE } from '@once-upon-a-diff/terms/patterns';
import { optional } from '@once-upon-a-diff/foundation/input';
import { REPO_RE } from '@once-upon-a-diff/foundation/repos';
import { isDropped } from './card-state.ts';
import { pastIso } from './fold.ts';
import { byName } from './store-checks.ts';
import type { CardEvent } from './store-writes.ts';
import type { BacklogItem } from './types.ts';

export function startEvent(
  item: BacklogItem,
  input: { branch: string; repo?: string | null; by?: string | null },
): CardEvent {
  if (isDropped(item)) {
    throw new Error(`${item.id} was dropped`);
  }
  const branch = optional(input.branch, 'the branch', CARD_BRANCH_RE);
  if (!branch) {
    throw new Error('a branch is needed');
  }
  return {
    op: 'start',
    id: item.id,
    branch,
    repo: optional(input.repo, 'the repo', REPO_RE),
    by: byName(input.by),
  };
}

export function attachEvent(
  item: BacklogItem,
  input: { repo: string; branch: string; by?: string | null },
): CardEvent | null {
  if (isDropped(item)) {
    return null;
  }
  const repo = optional(input.repo, 'the repo', REPO_RE);
  const branch = optional(input.branch, 'the branch', CARD_BRANCH_RE);
  if (!repo || !branch) {
    throw new Error('a repo and a branch are needed to attach');
  }
  if (item.attached?.repo === repo && item.attached.branch === branch) {
    return null;
  }
  return { op: 'attach', id: item.id, repo, branch, by: byName(input.by) };
}

export function dropEvent(id: string, who?: string | null, closedAt?: string | null): CardEvent {
  const closed = pastIso(closedAt);
  return {
    op: 'drop',
    id,
    ...(closed ? { closed_at: closed } : {}),
    by: byName(who),
  };
}

export function reopenEvent(item: BacklogItem, who?: string | null): CardEvent {
  if (!isDropped(item)) {
    throw new Error(`${item.id} is ${item.state}, only a dropped item can be reopened`);
  }
  return { op: 'reopen', id: item.id, by: byName(who) };
}
