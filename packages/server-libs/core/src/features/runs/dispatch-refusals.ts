import { namedByRuns } from '@once-upon-a-diff/state/queues/backlog/phase';
import type { BacklogStore } from '@once-upon-a-diff/state/queues/backlog/index';
import { readAgents } from '@once-upon-a-diff/state/records/agents/read';
import { keepsApproval } from '@once-upon-a-diff/state/records/agents/ledger';
import { isDropped, isLanded, isOnHold } from '@once-upon-a-diff/state/queues/backlog/cards/state';
import {
  DISPATCH_ROLES,
  text,
  type DispatchInput,
  type DispatchRole,
  type Item,
} from './dispatch-input.ts';

/** The shape of a launch: its role and the author's two shapes, a plan and a build. */
export function refuseBadShape(input: DispatchInput): void {
  if (!DISPATCH_ROLES.includes(input.role)) {
    throw new Error(`the role must be one of ${DISPATCH_ROLES.join(', ')}`);
  }
  if (input.plan && input.fromNotes) {
    throw new Error('--plan and --from-notes are two shapes of an author: pass one');
  }
  if ((input.plan || input.fromNotes) && input.role !== 'author') {
    throw new Error('--plan and --from-notes are for --role author');
  }
  refuseKeepFlags(input);
}

function refuseKeepFlags(input: DispatchInput): void {
  if (keepsApproval(input) && input.role !== 'fixer') {
    throw new Error('--rebase, --conflict-fix and --deploy-fix are for --role fixer');
  }
}

/** The roles that build, review or tell code: a research card takes none. */
const CODE_ROLES: DispatchRole[] = [
  'author',
  'fixer',
  'critic',
  'storyteller',
  'writer',
  'finisher',
];

/** Whether a card has code state: a branch, or a work run naming it. Marking it research would close it with no critic or deploy. */
const hasCodeState = (home: string, item: Item): boolean =>
  !!item.branch || namedByRuns(item, readAgents(home).agents);

function refuseResearchMismatch(home: string, item: Item, role: DispatchRole): void {
  if (item.research && CODE_ROLES.includes(role)) {
    throw new Error(
      `${item.id} is a research card (no code): dispatch --role research, or once-upon backlog research ${item.id} --off first`,
    );
  }
  if (role === 'research' && !item.research && hasCodeState(home, item)) {
    throw new Error(
      `${item.id} has code (a branch or a work run): a research mark would close it at the hand-back. Use --role helper for a lookup on it`,
    );
  }
}

/** The card, when a run can be launched for it: one that is there and neither dropped, landed, nor (for an author) on hold. */
export function launchableCard(home: string, store: BacklogStore, input: DispatchInput): Item {
  const item = store.items().find((one) => one.id === input.card);
  if (!item) {
    throw new Error(`no backlog item ${input.card}`);
  }
  if (isDropped(item)) {
    throw new Error(`${item.id} was dropped`);
  }
  if (isLanded(item)) {
    throw new Error(`${item.id} already landed (done)`);
  }
  refuseResearchMismatch(home, item, input.role);
  if (input.role === 'author' && isOnHold(item)) {
    throw new Error(
      `${item.id} is on hold (paused): release it with once-upon backlog hold ${item.id} --off to launch an author`,
    );
  }
  return item;
}

/** The branch the work is on: the card's, or the one typed for a card with none. */
export function branchOf(item: Item, input: DispatchInput): string {
  // a research run has no branch: the card's id names its run and notes
  if (input.role === 'research') {
    return item.branch ?? text(input.branch) ?? item.id;
  }
  const branch = item.branch ?? text(input.branch);
  if (!branch) {
    throw new Error(`${item.id} has no branch: pass --branch NAME (the branch the work is on)`);
  }
  return branch;
}

/** The author's plan has no success check; an author that builds and a fixer have one. */
export function refuseNoCheck(input: DispatchInput): void {
  const { role } = input;
  const needsCheck = role === 'author' ? !input.plan : role === 'fixer';
  if (needsCheck && !text(input.check)) {
    throw new Error(
      `a${role === 'author' ? 'n' : ''} ${role} needs --check TEXT, its success check`,
    );
  }
}

/** A chapter writer and a finisher read a story folder, which they are told by flags. */
export function refuseNoStory(input: DispatchInput): void {
  if (input.role === 'writer' && (!text(input.key) || !text(input.dir))) {
    throw new Error('a chapter writer needs --key KEY and --dir DIR (the story folder)');
  }
  if (input.role === 'finisher' && (!text(input.story) || !text(input.dir))) {
    throw new Error('a finisher needs --story ID and --dir DIR (the story folder)');
  }
}
