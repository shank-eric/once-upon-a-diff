/*
 * The agent board's cards (a backlog or PR card with its session, build, review, links and worktrees) and the columns
 * they sit in. Types only: nothing here runs.
 */

import type { StoryRequest } from '../panel/types.ts';
import type { BoardAgent, BoardStatus, BoardSubagents } from './agent-types.ts';
import type {
  BoardBuild,
  BoardListening,
  BoardOutside,
  BoardReview,
  BoardStartedLinks,
  BoardWorktree,
} from './worktree-types.ts';

/** The board's columns, in the order the work moves through them: `thinking`, `checks`, `hold`, `research` and `error` show only when a card is in them, and idle cards are a lane of their own. */
export type BoardColumn =
  | 'backlog'
  | 'thinking'
  | 'working'
  | 'checks'
  | 'hold'
  | 'waiting'
  | 'research'
  | 'ready'
  | 'ship'
  | 'pr_open'
  | 'back'
  | 'done'
  | 'idle'
  | 'error';

/** What GitHub says about a PR (one host query, kept a few minutes). */
export interface PrInfo {
  number: number;
  url: string;
  title: string;
  state: 'open' | 'merged' | 'closed';
  draft: boolean;
  /** the PR's head branch */
  branch: string | null;
  /** who opened it, and whether that is the signed-in gh user (the board shows only PRs you authored) */
  author: string | null;
  mine: boolean;
  /** GitHub is waiting on you by name (a request to a team you are in is not counted, and the review-requested search skips it too) */
  review_requested: boolean;
  approvals: number;
  /** the base branch's required approving reviews, from its protection rule or rulesets when readable (null: none set, or not visible to you) */
  required: number | null;
  review: 'approved' | 'changes_requested' | 'review_required' | null;
  checks: 'success' | 'failure' | 'pending' | null;
  /** whether the merge button is clickable, and the one thing to say about it: "ready to merge", or what blocks it */
  merge: { ready: boolean; text: string; tone: 'ok' | 'warn' | 'bad' } | null;
  merged_at: string | null;
  /** review threads still open */
  unresolved: number;
  /** the signed-in user's latest review, comment or push on it */
  viewer_at: string | null;
  /**
   * when someone else last asked something of you (people only: no bots, no AI-review comments).
   * On your own PR: a standing changes-requested review, or an open review thread whose last comment is theirs.
   * On someone else's: only an open review thread you are in whose last comment is theirs. New threads you aren't in,
   * and other reviewers' changes requested, are not asked of you.
   */
  others_at: string | null;
}

/** A Claude Code session working on a card, as the board knows it. */
export interface BoardSession {
  id: string;
  title: string;
  cwd: string;
  branch: string | null;
  status: BoardStatus;
  detail: string | null;
  /** when it entered this status, as far as the bridge knows */
  since: string | null;
  /** where the status came from: Claude Code's registry, with the status hook's Waiting and Done */
  source: 'registry';
  /** its iTerm tab is known, so `POST /api/board/focus` can bring it to the front */
  focus: boolean;
  /** how full its context window is (%), when its status line says (board/statusline.ts) */
  context?: number | null;
  /**
   * when it last went quiet (its turn ended), from Claude Code's registry; null while it is busy. The tab's own
   * status can change on a glance, so the board splits Done (context still cached) from Idle by this.
   */
  rested_at?: string | null;
  /** busy with no author or fixer run open under its id, and a card of its own (never one on a work card, or one a started item or a run rides on): it is thinking, not working on a card's run (Thinking) */
  thinking?: true;
  /** it was Thinking, went idle within the finished-agent timer (`finishedWaitMinutes`), and is a card of its own: it is in Research until the timer runs out */
  researched?: true;
  /** a run that is no longer open placed it on this card (its latest started run names it): it is listed here and does not decide the card's column */
  listed?: true;
}

/**
 * One card. kind `work` is a branch or PR with the sessions and agents working on it inside; `session` is a session
 * that is not on a branch of its own (the default branch, or no repo); `agent` is a registered agent that no card's repo,
 * branch, PR or card names, or whose session is gone.
 */
export interface BoardCard {
  id: string;
  kind: 'work' | 'session' | 'agent' | 'backlog';
  title: string;
  repo: string | null;
  branch: string | null;
  /** the lane key: the repo's owner/name, else the folder's name (or "General") */
  lane: string;
  column: BoardColumn;
  /** the question or status line worth reading at a glance */
  detail: string | null;
  /** when the card entered its column, as far as the bridge knows */
  since: string | null;
  pr: PrInfo | null;
  /** set only when true: GitHub has not answered about this PR (so `pr` is a stub) or not within the last 15 minutes, so `pr` may be out of date */
  pr_unconfirmed?: true;
  /** set only when it has some: the subagents of its sessions that nobody registered (light rows; no card of their own, no part in its column) */
  subagents?: BoardSubagents;
  /** the built story, when there is one (a PR story, else a local story of the branch: no url, its page link is asked for): reviewed, and `unread` when it was built after you last opened or reviewed it */
  story: {
    id: string;
    kind: 'pr' | 'local';
    url: string | null;
    reviewed: boolean;
    unread: boolean;
    /** questions you asked in the story whose answers you haven't read */
    unread_answers: number;
    /** a local story approved for its current head: ready to ship (null: not approved) */
    approved_at: string | null;
    /** a storyless review (a by-folder local story): Build story still tells one */
    storyless?: true;
    /** a local story with a PR title and body to copy (absent: none) */
    pr_draft?: true;
  } | null;
  /**
   * a work card with an open PR whose local checkout has commits origin's branch lacks (a fix made after review), and
   * the local story of that checkout (null when the branch has none: the count then comes from the checkout alone).
   * `diverged`: origin's branch is not an ancestor of the head (rewritten history), so what is ahead needs a force-push by hand.
   */
  ahead?: { count: number; story: string | null; diverged?: true } | null;
  /** a session is building, rebuilding or fixing for it (a claimed request) */
  building: {
    kind: StoryRequest['kind'] | 'write';
    since: string | null;
    by: string | null;
  } | null;
  sessions: BoardSession[];
  agents: BoardAgent[];
  /** an agent card's parent session, by title */
  parent: string | null;
  /** the session a click on the card brings to the front: its busiest or waiting one, or an agent's parent; null when none is known */
  focus_session: string | null;
  /** that session's iTerm tab is known (the control is disabled otherwise) */
  can_focus: boolean;
  /** a session is listening for this card's story (its own listener), and which session it is */
  listening: BoardListening | null;
  /** Build story, for a card with a session and a branch or PR but no story yet */
  build: BoardBuild | null;
  /**
   * The branch's checkout, for Review (a storyless review of its diff: POST /api/board/review) and for the path Build story
   * names: a finished author's commit waiting on your review, or a work card's branch with no PR. Absent otherwise
   */
  review?: BoardReview | null;
  /**
   * The branch moved past what was reviewed and no run accounts for its tip (a listener edited in place, or someone committed by
   * hand): the card is Working, labelled "changed outside a run", and Record as fix (POST /api/board/record-fix) records the
   * tip as a done fixer run on the card. Absent when a run covers the tip, or the branch has not moved
   */
  outside?: BoardOutside | null;
  /**
   * A backlog card's latest critic findings still open: `left` for the reader (`agent left`) or `lapsed` (nobody handled them for
   * STALE_MS). Absent while a fix is due, an agent works, the card is Done, or a fix run or a newer critic came after
   */
  findings?: 'left' | 'lapsed';
  /** a backlog card's item (the Backlog column: src/board/backlog.ts) */
  backlog?: {
    id: string;
    added_by: string;
    /**
     * work was started on a branch but no card for it exists yet. `on` is always null now (the voice session's and a listening
     * one's are in `links.sessions`); the field stays so the board's wire shape does not change
     */
    started: {
      branch: string | null;
      at: string | null;
      on: string | null;
      /** what is working it: worktrees on the branch, sessions on it, the registered agent that started it, whether it merged */
      links?: BoardStartedLinks | null;
    } | null;
    /** maybe someday: set only when true (an open, unworked card the Someday section lists, out of the main Backlog) */
    someday?: true;
    /**
     * the Hold / Release button: `on` while the item is on hold (a live run included, when `on_hold` is not set), `off` while
     * `backlog hold` would take it; absent for a closed item
     */
    hold?: 'on' | 'off';
    start_line: string;
    /**
     * an open item whose run is in the registry (no `start` needed): what is working it, and whether the agent
     * only tried it (failed, stopped, or finished long ago) so the card is back in Backlog
     */
    agent?: { links: BoardStartedLinks; tried: boolean } | null;
    /**
     * the open card this one waits for (`backlog after`): it shows "waits for <title>", and a built and checked one is On hold, never Waiting.
     * `released`: that card is approved (its story at its head, Ready to ship, or an approving PR review), so this one is free to review and
     * approve and the chip reads "ships after <title>": only shipping waits for it to land
     */
    waits_for?: { id: string; title: string; released?: true };
  } | null;
  /**
   * on hold by hand (`backlog hold`): a paused card the On hold column lists, with its reason and when. Set only when no run on the card is
   * live (a held card with a live run stays in its column until the run ends). Its work, stories and runs still count.
   */
  on_hold?: { reason: string | null; at: string | null };
  /** a card in On hold for the card it waits for (`backlog after`) whose story is parked for your review: the story is ready to read, the card cannot ship yet */
  story_ready?: true;
  /** the card this local story's work card began as landed (`backlog done`), and when: the story is Done, then off the board */
  landed?: { card: string; at: string };
  /** backlog items this work card began as: the work's story and column carry on from here */
  from_backlog?: { id: string; title: string; hold?: 'on' | 'off' }[];
  /** the git worktrees tied to this card (same repo and branch, a session inside, or listed by a started backlog item) */
  worktrees?: BoardWorktree[];
}
