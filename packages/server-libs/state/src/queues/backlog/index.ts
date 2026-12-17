/**
 * The board's Backlog column: things to do later, kept by Once Upon in <home>/backlog.jsonl. One JSON event a line,
 * appended (never rewritten), so the CLI (in-process) and the bridge (page clicks) can both write without a lock, and
 * a drop is recoverable by hand. Everything goes through BacklogStore, so the file can be swapped for another store
 * without touching the board or the CLI.
 *
 * The format of each event is the contracts package's (contracts/src/files/schemas.ts); this lists them for the fold:
 *
 *   {op:'add',   id, title, note, repo, branch, source?, worktree?, pr?, story?, session?, by, at}   `source` (ADR-29): what made the card, `backlog` when absent
 *   {op:'start', id, branch, repo, by, at}     work began on that branch
 *   {op:'link',  id, repo?, branch?, worktree?, pr?, story?, session?, source?, merge_noticed_at?, by, at}   a fact learned about the card, written once onto it. Sets only the
 *                                              fields it carries, on a card that is not dropped or landed; never touches the state, `started_at`, `landed_*`,
 *                                              or `someday`. `source` only as `backlog`: `backlog adopt` lists a card an agent made
 *   {op:'done',  id, sha?, merged_at?, by, at} the work landed (`merged_at`: when its PR merged, so `landed_at` is that time; a local deploy, or the bridge seeing the card's PR merge: landing/merged.ts); an open item can land too
 *   {op:'drop',  id, by, at}
 *   {op:'reopen', id, by, at}                  a dropped item is open again (a new `start` after a drop is still ignored)
 *   {op:'undrop', id, by, at}                  a dropped item is exactly as it was before its latest drop (state, attach, start, hold, someday and the old `dropped_at`); a reopen wipes those
 *   {op:'unlink', id, worktree, by, at}        clears the stored `worktree` when it is still that path (Clean up removed the folder), on a card that is not dropped or landed
 *   {op:'move',  id, before | edge, by, at}   `before` is another item's id; `edge` is 'top' or 'bottom'
 *   {op:'edit',  id, title?, note?, repo?, story?, by, at}   only the fields that changed; an empty note, repo or story clears it. An open item only; a started one takes the story alone
 *   {op:'claim', id, agent, sid?, session?, worktree?, by, at}   retired (ADR-29: a card's runs say who works it): nothing writes it now, an old row is read for
 *                                              its `worktree` (the card's checkout until a `link` says another) and ends someday
 *   {op:'hold',  id, on, reason?, by, at}     the card is on hold: paused, out of the board's columns (the On hold column) while its work still counts.
 *                                              No author starts on it. `on:false` releases it; a done, a drop or a reopen clears it too
 *   {op:'research', id, on, by, at}           a research card (no code): its research run's done hand-back lands it
 *   {op:'skip_critic', id, on, by, at}        the card's critic is skipped by hand: a built card with no passing critic reads Ready (phase/index.ts row 5)
 *                                              instead of Waiting. `on:false` clears it; a reopen clears it too
 *   {op:'after', id, other?, by, at}          the card waits for card `other` to land: the board shows it in Agent checks, or On hold once checked, until that card lands or is dropped
 *                                              (read at the time, never written away: cards/state.ts `waitsOn`). No `other` clears it
 *   {op:'someday', id, on, by, at}            maybe someday: an open card nobody is working leaves the main list for the Someday section,
 *                                              keeping its place in the order (`on:false` puts it back there). A start, a done,
 *                                              a drop or a reopen clears it: work on the card brings it back
 *
 * The items come back in order: an add goes to the bottom, and a move puts one item before another or at an edge.
 * A move names where it goes relative to the other items, never an index, so it folds the same whatever was added or
 * dropped in between, and the page shows the order within each repo lane.
 *
 * An open item is a card in the Backlog column, in its repo's lane. A started item leaves the column and is one piece of
 * work shown once: it rides on the card its work is on (the work card for its repo and branch: "from backlog"), or, with
 * no card, is a card of its own: in Backlog until a run, a session or a landing says more, then in Done once it merged,
 * landed or its agent finished. That is worked out on read, so a board snapshot never writes.
 *
 * The code is in four modules: backlog-inputs.ts (what the store takes), backlog-fold.ts (the event fold),
 * backlog-store.ts (BacklogStore) and backlog-cards.ts (items as board cards). This file keeps the one import path.
 */
export * from './inputs.ts';
export * from './fold/index.ts';
export * from './store/index.ts';
export * from './cards/index.ts';
