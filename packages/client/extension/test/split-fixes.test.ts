import { test, after } from 'node:test';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { document, fire, tick, window, worker } from './preact-env.ts';

Object.assign(globalThis, {
  requestAnimationFrame: (run: () => void) => setTimeout(run, 0),
  cancelAnimationFrame: (id: ReturnType<typeof setTimeout>) => clearTimeout(id),
});
// linkedom has no composedPath: the target a browser would name first
(window.Event.prototype as unknown as { composedPath(this: Event): unknown[] }).composedPath =
  function (this: Event) {
    return [this.target];
  };
const { createPrTags } = await import('../src/content/pr-tags.ts');
const { createFilesChangedPage } = await import('../src/content/pages/files-changed/index.ts');

const PULL = { repo: 'acme/widgets', number: 7 };
const stale = { ...PULL, state: 'ready', story: 's1', stale: true, story_head: 'aaaaaaa' };

test('an Update click merges into the status as it is after the bridge answers, not as it was at the click', async () => {
  const tags = createPrTags({ attr: 'data-t' });
  worker.answer = (message) =>
    (message as { path: string }).path.includes('status-many')
      ? { ok: true, status: 200, body: { results: [stale] } }
      : { ok: false, status: 0 };
  await tags.look([PULL], { force: true });
  const host = tags.hostFor(PULL);
  document.body.append(host);
  tags.show(host, PULL);
  await tick();
  // a poll's look lands while the build request is in flight
  const newer = { ...stale, story_head: 'bbbbbbb' };
  worker.answer = (message) => {
    if ((message as { path: string }).path.includes('status-many')) {
      return { ok: true, status: 200, body: { results: [newer] } };
    }
    return { ok: true, status: 200, body: { state: 'ready', request: { requested_at: 'now' } } };
  };
  const answering = (async () => {
    const pending = tags.look([PULL], { force: true });
    await pending;
  })();
  fire(host.shadowRoot!.querySelector('button[data-act="update"]')!, 'click');
  await answering;
  for (let tries = 0; tries < 50 && !tags.resultOf(PULL)?.updating; tries++) {
    await tick();
  }
  const after = tags.resultOf(PULL)!;
  assert.equal(after.updating, true);
  assert.equal(after.story_head, 'bbbbbbb', 'the newer look is kept');
  host.remove();
});

test('the Files changed page builds its tags without reading page before it is declared', async () => {
  const failures: unknown[] = [];
  const race = Promise.race.bind(Promise);
  Promise.race = ((inputs: Iterable<unknown>) => {
    for (const input of inputs) {
      Promise.resolve(input).catch((error) => failures.push(error));
    }
    return race(inputs as never);
  }) as typeof Promise.race;
  try {
    createFilesChangedPage();
    await tick();
  } finally {
    Promise.race = race;
  }
  assert.deepEqual(
    failures.filter((error) => error instanceof ReferenceError),
    [],
  );
});

test('the Files changed page hands the whitespace check a keepPanelPlace that takes the key', () => {
  const source = readFileSync(
    new URL('../src/content/pages/files-changed/index.ts', import.meta.url),
    'utf8',
  );
  assert.match(
    source.slice(source.indexOf('createWhitespaceCheck({')),
    /keepPanelPlace:\s*\(key\) => keepPanelPlace\(page, key\)/,
  );
});

// the pages' polls keep timers the pages never stop
after(() => setImmediate(() => process.exit(process.exitCode ?? 0)));
