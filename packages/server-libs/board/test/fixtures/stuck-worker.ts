/** A stand-in for the board's worker thread: nowMs 1 never answers (a hung build), nowMs 2 spins 400 ms on its own thread, any other answers at once. */
import { parentPort } from 'node:worker_threads';

parentPort?.on('message', (request: { id: number; nowMs: number }) => {
  if (request.nowMs === 1) {
    for (;;) {
      /* hung */
    }
  }
  if (request.nowMs === 2) {
    const until = Date.now() + 400;
    while (Date.now() < until) {
      /* a spinning stage */
    }
  }
  parentPort?.postMessage({ id: request.id, ok: true, reply: { spun: request.nowMs } });
});
