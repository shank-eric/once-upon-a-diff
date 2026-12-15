import { test } from 'node:test';
import assert from 'node:assert/strict';
import { forceLeaseLine } from '@once-upon-a-diff/terms/git-lines';
import {
  askedOn,
  box,
  commit,
  document,
  mountApp,
  refuse,
  reply,
  requests,
  settle,
  store,
  window,
} from './local-env.ts';

const copied: string[] = [];
Object.defineProperty(globalThis.navigator, 'clipboard', {
  configurable: true,
  value: { writeText: async (value: string) => void copied.push(value) },
});

const { page, usage } = await import('../public/local/page.ts');
// the bridge says the usage capture is off, so the counter's timer doesn't keep the process up
reply('POST usage', { on: false });
test.after(() => usage.flush());
reply('GET version', () => ({ version: 'v1' }));

let app: Awaited<ReturnType<typeof mountApp>> | null = null;
async function open(over: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) {
  page.overlay = { sendFixes: async () => {}, refreshFixes: () => {} } as never;
  // hidden: a redraw does not mount the real panel again
  app = await mountApp(over, { panelOpen: false, hidden: true, ...extra });
  await settle();
}
const one = (selector: string) => document.querySelector(selector) as HTMLElement | null;
const approved = { at: '2026-11-05T10:00:00Z', head_oid: 'a'.repeat(40) };
const pr = (over: Record<string, unknown> = {}) => ({
  repo: 'acme/widgets',
  branch: 'work',
  base: 'main',
  head_sha: 'c'.repeat(40),
  remote: { state: 'same', sha: 'c'.repeat(40) },
  to_push: [],
  draft: null,
  pull: null,
  ...over,
});

test.beforeEach(() => {
  requests.length = 0;
  reply('GET pr', pr());
  store.set({
    ship: { dialog: null, approveFailure: '', prView: null },
  });
});
test.afterEach(() => {
  app?.unmount();
  app = null;
});

test('Approve is off on a read-only link and says why, and a storyless review has none', async () => {
  await open();
  assert.ok(one('.ou-local-approve')!.hasAttribute('disabled') === false);
  app!.unmount();
  const copy = { read_only: true };
  page.overlay = null;
  app = await mountApp({}, { hidden: true });
  store.set({ story: { ...(store.get().story as object), ...copy } as never });
  await settle();
  assert.ok(one('.ou-local-approve')!.hasAttribute('disabled'));
  assert.match(one('.ou-local-approve')!.getAttribute('title')!, /read-only/);
  store.set({
    story: {
      ...(store.get().story as { local: object }),
      local: { ...(store.get().story as { local: object }).local, storyless: true },
    } as never,
  });
  await settle();
  assert.ok(one('.ou-local-approve') === null);
});

test('Approve sends the head the page shows, then shows when and where, with Unapprove', async () => {
  await open();
  reply('POST approve', { approved });
  one('.ou-local-approve')!.click();
  await settle();
  assert.deepEqual(askedOn('POST approve')[0].body, { approved: true, head_sha: 'b'.repeat(40) });
  assert.match(one('.ou-local-approved')!.textContent!, /^Approved at aaaaaaa/);
  reply('POST approve', { approved: null });
  one('.ou-local-unapprove')!.click();
  await settle();
  assert.deepEqual(askedOn('POST approve')[1].body, { approved: false, head_sha: 'b'.repeat(40) });
  assert.ok(one('.ou-local-approve'));
});

test('approving again drops the note of the lapsed approval at once', async () => {
  await open();
  const lapse = {
    at: approved.at,
    tip: 'c'.repeat(40),
    changes: [{ kind: 'added', sha: 'c'.repeat(40), subject: 'extra' }],
  };
  store.set({
    story: {
      ...(store.get().story as { local: object }),
      local: { ...(store.get().story as { local: object }).local, lapse },
    } as never,
  });
  await settle();
  assert.ok(one('.ou-local-lapsed'));
  reply('POST approve', { approved });
  one('.ou-local-approve')!.click();
  await settle();
  assert.equal(one('.ou-local-lapsed'), null);
});

test('an Approve the bridge refuses says why beside the button, and the next try clears it', async () => {
  await open();
  reply('POST approve', refuse('the branch moved'));
  one('.ou-local-approve')!.click();
  await settle();
  assert.match(one('.ou-local-top')!.textContent!, /the branch moved/);
  reply('POST approve', { approved });
  one('.ou-local-approve')!.click();
  await settle();
  assert.doesNotMatch(one('.ou-local-top')!.textContent!, /the branch moved/);
});

test('Approve goes once the branch has an open PR with nothing to push, and stays gone across a reload of the story', async () => {
  reply('GET pr', pr({ pull: { number: 7, url: 'u' } }));
  await open();
  assert.ok(one('.ou-local-approve') === null);
  const { loadStory } = await import('../public/local/actions.ts');
  loadStory(store.get().story as never);
  await settle();
  assert.ok(one('.ou-local-approve') === null, 'a reload does not bring it back');
});

test('Approve stays on a branch whose open PR is behind it (ahead) or rewritten (diverged)', async () => {
  for (const remote of [
    { state: 'ahead', sha: 'f'.repeat(40) },
    { state: 'diverged', sha: 'f'.repeat(40) },
  ]) {
    reply('GET pr', pr({ pull: { number: 7, url: 'u' }, remote, to_push: [commit('a1', 'one')] }));
    store.set({ ship: { dialog: null, approveFailure: '', prView: null } });
    await open();
    assert.ok(one('.ou-local-approve'), remote.state);
    app!.unmount();
    app = null;
  }
});

test('Create pull request shows on a branch, and opens the box', async () => {
  await open();
  assert.ok(one('.ou-local-pr'));
  one('.ou-local-pr')!.click();
  await settle();
  assert.match(box()!.textContent!, /Create pull request/);
});

test('no Create pull request on the base branch, which a push would send whole', async () => {
  reply('GET pr', pr({ branch: 'main', base: 'main' }));
  await open({ branch: 'main' });
  assert.ok(one('.ou-local-pr') === null);
});

test('no Create pull request on a detached head', async () => {
  await open({ branch: null });
  assert.ok(one('.ou-local-pr') === null);
});

test('the look for a PR at start turns the button into Open PR #N and takes Approve away', async () => {
  reply('GET pr', pr({ pull: { number: 7, url: 'https://github.com/acme/widgets/pull/7' } }));
  await open();
  const link = one('.ou-local-pr-link') as HTMLAnchorElement;
  assert.equal(link.textContent, 'Open PR #7');
  assert.equal(link.getAttribute('href'), 'https://github.com/acme/widgets/pull/7');
  assert.ok(one('.ou-local-approve') === null);
  assert.ok(one('.ou-local-pr') === null);
});

test('a branch that is ahead of its PR shows how far, with a Push that opens the box', async () => {
  reply(
    'GET pr',
    pr({
      pull: { number: 7, url: 'u' },
      remote: { state: 'ahead', sha: 'f'.repeat(40) },
      to_push: [commit('a1', 'one'), commit('b2', 'two')],
    }),
  );
  await open();
  assert.equal(one('.ou-local-ahead')!.textContent, '2 commits ahead');
  one('.ou-local-push-ahead')!.click();
  await settle();
  assert.match(box()!.textContent!, /Push work/);
  assert.match(box()!.textContent!, /Pushing sends 2 commits/);
});

test('a branch level with its PR shows no Push and no force line', async () => {
  reply('GET pr', pr({ pull: { number: 7, url: 'u' } }));
  await open();
  assert.ok(one('.ou-local-push-ahead') === null);
  assert.ok(one('[data-force-line]') === null);
  assert.ok(one('.ou-local-rewritten') === null);
});

test('a rewritten branch shows a chip and a copy-only force line, and no Push', async () => {
  const sha = 'f'.repeat(40);
  reply('GET pr', pr({ pull: { number: 7, url: 'u' }, remote: { state: 'diverged', sha } }));
  await open();
  assert.match(one('.ou-local-rewritten')!.textContent!, /rewritten, needs force-push/);
  assert.ok(one('.ou-local-push-ahead') === null);
  const copy = one('[data-force-line]')!;
  assert.match(copy.textContent!, /Copy force-push line/);
  copy.click();
  await settle();
  assert.deepEqual(copied, [
    forceLeaseLine({ branch: 'work', expectedSha: sha, headSha: 'c'.repeat(40) }),
  ]);
  assert.equal(askedOn('POST pr').length, 0, 'nothing runs it');
});

test('a branch only behind its PR shows no force line, no rewritten chip and no Push', async () => {
  reply(
    'GET pr',
    pr({ pull: { number: 7, url: 'u' }, remote: { state: 'behind', sha: 'f'.repeat(40) } }),
  );
  await open();
  assert.ok(one('[data-force-line]') === null);
  assert.ok(one('.ou-local-rewritten') === null);
  assert.ok(one('.ou-local-push-ahead') === null);
  assert.ok(one('.ou-local-approve') === null);
});

test('the page follows the story while the panel is closed, and stops when it is taken away', async () => {
  await open();
  const looks = () => askedOn('GET version').length;
  assert.ok(looks() >= 1, 'a closed panel looks for a new version at once');
  app!.unmount();
  app = null;
  const before = looks();
  window.dispatchEvent(new window.Event('focus'));
  await settle();
  assert.equal(looks(), before, 'no look after the page is gone');
});

test('Show story is there while the reviewer has the panel closed', async () => {
  await open();
  assert.ok(one('.ou-local-reopen'));
  app!.unmount();
  page.overlay = null;
  app = await mountApp({}, { hidden: false, panelOpen: true });
  assert.ok(one('.ou-local-reopen') === null, 'not before the panel mounts, nor while it is open');
});

const draft = {
  title: 'Fix the tab bounce',
  body: '## Summary\n\nTabs stay put.',
  base: null,
  at: 'x',
};
const toggle = () => one('[data-pr-text-toggle]');

async function openPrText() {
  toggle()!.click();
  await settle();
}

test('a story with a PR text shows it to copy before any PR, title and body exactly as saved', async () => {
  reply('GET pr', pr({ draft }));
  await open();
  assert.ok(one('.ou-local-pr'));
  assert.ok(one('[data-pr-text-title]') === null, 'folded until asked');
  await openPrText();
  copied.length = 0;
  one('[data-pr-text-title]')!.click();
  await settle();
  one('[data-pr-text-body]')!.click();
  await settle();
  assert.deepEqual(copied, [draft.title, draft.body]);
  assert.equal((one('.ou-ui-pr-text-title') as HTMLInputElement).value, draft.title);
  assert.equal((one('.ou-ui-pr-text-body') as HTMLTextAreaElement).value, draft.body);
  assert.equal(askedOn('POST pr').length, 0, 'copy only');
});

test('with an open PR and nothing to push, the PR text is still there beside the PR link', async () => {
  reply('GET pr', pr({ draft, pull: { number: 7, url: 'u' } }));
  await open();
  assert.ok(one('.ou-local-pr-link'));
  assert.ok(toggle());
  await openPrText();
  assert.ok(one('[data-pr-text-title]'));
  assert.ok(one('[data-pr-text-body]'));
});

test('with an open PR and commits ahead, the PR text sits beside Push', async () => {
  reply(
    'GET pr',
    pr({
      draft,
      pull: { number: 7, url: 'u' },
      remote: { state: 'ahead', sha: 'f'.repeat(40) },
      to_push: [commit('a1', 'one')],
    }),
  );
  await open();
  assert.ok(one('.ou-local-push-ahead'));
  await openPrText();
  assert.ok(one('[data-pr-text-body]'));
});

test('the PR text stays after approval, and a story with no draft shows no control', async () => {
  reply('GET pr', pr({ draft }));
  await open();
  reply('POST approve', { approved });
  one('.ou-local-approve')!.click();
  await settle();
  assert.ok(one('.ou-local-approved'));
  assert.ok(toggle());
  app!.unmount();
  app = null;
  reply('GET pr', pr());
  store.set({ ship: { dialog: null, approveFailure: '', prView: null } });
  await open();
  assert.ok(toggle() === null);
});

test('with no clipboard the buttons say so and the text is in fields to select', async () => {
  reply('GET pr', pr({ draft }));
  await open();
  await openPrText();
  Object.defineProperty(globalThis.navigator, 'clipboard', {
    configurable: true,
    value: undefined,
  });
  try {
    one('[data-pr-text-title]')!.click();
    await settle();
    assert.equal(one('[data-pr-text-title]')!.textContent, "Couldn't copy");
    assert.equal((one('.ou-ui-pr-text-body') as HTMLTextAreaElement).value, draft.body);
  } finally {
    Object.defineProperty(globalThis.navigator, 'clipboard', {
      configurable: true,
      value: { writeText: async (value: string) => void copied.push(value) },
    });
  }
});

test('opening the PR text reads the draft again, so a corrected title and body are what get copied', async () => {
  reply('GET pr', pr({ draft }));
  await open();
  const reads = () => askedOn('GET pr').length;
  const before = reads();
  const corrected = { ...draft, title: 'A corrected title', body: 'A corrected body' };
  reply('GET pr', pr({ draft: corrected }));
  await openPrText();
  assert.equal(reads(), before + 1, 'one read on open');
  assert.equal((one('.ou-ui-pr-text-title') as HTMLInputElement).value, corrected.title);
  assert.equal((one('.ou-ui-pr-text-body') as HTMLTextAreaElement).value, corrected.body);
  await settle();
  assert.equal(reads(), before + 1, 'none while it stays open');
});
