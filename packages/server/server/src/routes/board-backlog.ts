import type { MoveTo } from '@once-upon-a-diff/state/queues/backlog/index';
import { HttpError } from '../request.ts';
import { parseBody } from '../validate.ts';
import type { Call } from '../types.ts';

/** An error from the backlog's checks (a bad repo, a missing title, an unknown item) is the caller's: 400. */
function asBadRequest<T>(run: () => T): T {
  try {
    return run();
  } catch (err) {
    throw new HttpError(400, (err as Error).message);
  }
}

/** POST {title, note?, repo?}: a new backlog item, by "board". */
export function addBacklog({ app, body: raw, send }: Call) {
  const { title, note, repo } = parseBody('boardBacklogAdd', raw);
  const item = asBadRequest(() =>
    app.board.addBacklog({ title, note: note || null, repo: repo || null, by: 'board' }),
  );
  return send(200, { ok: true, id: item.id });
}

/** POST {id, before | edge}: put a backlog item before another, or at the top or bottom. */
export function moveBacklog({ app, body: raw, send }: Call) {
  const { id, before, edge } = parseBody('boardBacklogMove', raw);
  const where: MoveTo = before ? { before } : { edge: edge === 'top' ? 'top' : 'bottom' };
  asBadRequest(() => app.board.moveBacklog(id, where, 'board'));
  return send(200, { ok: true });
}

/** POST {id, title?, note?, repo?}: change an open backlog item's title, note or repo (only what is sent changes). */
export function editBacklog({ app, body: raw, send }: Call) {
  const { id, title, note, repo } = parseBody('boardBacklogEdit', raw);
  // a repo typed in the form is saved, and the page is told when it looks wrong (asked before the edit: the edit would make it a card's)
  const warning = repo ? app.board.typedRepoNote(repo) : null;
  asBadRequest(() =>
    app.board.editBacklog(id, { title, note: note ?? undefined, repo: repo ?? undefined }, 'board'),
  );
  return send(200, { ok: true, ...(warning ? { warnings: [warning] } : {}) });
}

/** POST {id, on, reason?}: a card on hold (or released). The store refuses a closed card, as `backlog hold` does. */
export function holdBacklog({ app, body: raw, send }: Call) {
  const { id, on, reason } = parseBody('boardBacklogHold', raw);
  asBadRequest(() => app.board.holdBacklog(id, on, reason || null, 'board'));
  return send(200, { ok: true });
}

/** POST {id, on}: a card to the Someday section (or back). The ledger says whether an agent is working it (the store refuses then). */
export function somedayBacklog({ app, body: raw, send }: Call) {
  const { id, on } = parseBody('boardBacklogSomeday', raw);
  asBadRequest(() => app.board.somedayBacklog(id, on, 'board'));
  return send(200, { ok: true });
}

/** POST {id}: drop a backlog item. The line stays in the file. */
export function dropBacklog({ app, body, send }: Call) {
  const { id } = parseBody('boardBacklogDrop', body);
  asBadRequest(() => app.board.dropBacklog(id, 'board'));
  return send(200, { ok: true });
}
