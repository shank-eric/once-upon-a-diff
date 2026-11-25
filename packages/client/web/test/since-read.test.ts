import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  current,
  document,
  file,
  mountApp,
  reply,
  setStory,
  settle,
  fire,
  window,
} from './local-env.ts';

Object.assign(globalThis, { window, CSS: { escape: (text: string) => text } });
const { usage } = await import('../public/local/page.ts');
reply('POST usage', { on: false });
reply('GET version', () => ({ version: 'v1' }));
test.after(() => usage.flush());
const { offersSinceRead } = await import('../public/local/since-read.ts');

const READ = 'a'.repeat(40);
const TOLD = 'b'.repeat(40);

test('the view is offered only when the read head differs from the told head', () => {
  assert.equal(
    offersSinceRead({ since: { since_sha: READ, source: 'read' }, story_head: TOLD }),
    true,
  );
  assert.equal(
    offersSinceRead({ since: { since_sha: TOLD, source: 'read' }, story_head: TOLD }),
    false,
  );
  assert.equal(
    offersSinceRead({ since: { since_sha: READ, source: 'story' }, story_head: TOLD }),
    false,
  );
  assert.equal(
    offersSinceRead({ since: { since_sha: null, source: null }, story_head: TOLD }),
    false,
  );
  assert.equal(offersSinceRead(null), false);
});

const button = () => document.querySelector('.ou-local-since-read-toggle') as HTMLElement | null;

async function open(read: unknown) {
  reply('GET read', read);
  const app = await mountApp({ files: [file('a.ts', [' one', '+two'])] }, { hidden: true });
  await settle();
  return app;
}

test('the page shows the button when the read head differs and the changed files when it is clicked', async () => {
  reply('GET since', {
    available: true,
    reason: null,
    from: READ,
    to: TOLD,
    command: null,
    files: [file('fix.ts', [' x', '-y', '+Y'])],
  });
  const app = await open({ since: { since_sha: READ, source: 'read' }, story_head: TOLD });
  try {
    assert.ok(button());
    fire(button()!, 'click');
    await settle();
    const shown = [...document.querySelectorAll('.ou-local-since-read .ou-local-path')].map(
      (node) => node.textContent,
    );
    assert.deepEqual(shown, ['fix.ts']);
  } finally {
    app.unmount();
  }
});

test('the page offers nothing when the read head is the told head', async () => {
  const app = await open({ since: { since_sha: TOLD, source: 'read' }, story_head: TOLD });
  try {
    assert.equal(button(), null);
  } finally {
    app.unmount();
  }
});

test('an unavailable answer gives its reason and the command', async () => {
  reply('GET since', {
    available: false,
    reason: 'the branch no longer applies cleanly',
    from: READ,
    to: TOLD,
    command: 'git range-diff x..y z..w',
    files: [],
  });
  const app = await open({ since: { since_sha: READ, source: 'read' }, story_head: TOLD });
  try {
    fire(button()!, 'click');
    await settle();
    const text = document.querySelector('.ou-local-since-read')!.textContent;
    assert.match(text!, /no longer applies cleanly/);
    assert.match(text!, /git range-diff x\.\.y z\.\.w/);
  } finally {
    app.unmount();
  }
});

test('a story version change while the view is open keeps it, with the new answer', async () => {
  const answer = (name: string) => ({
    available: true,
    reason: null,
    from: READ,
    to: TOLD,
    command: null,
    files: [file(name, [' x', '-y', '+Y'])],
  });
  reply('GET since', answer('first.ts'));
  const app = await open({ since: { since_sha: READ, source: 'read' }, story_head: TOLD });
  try {
    fire(button()!, 'click');
    await settle();
    reply('GET since', answer('second.ts'));
    setStory({ ...(current() as object), version: 'v2' } as never);
    await settle();
    const shown = () =>
      [...document.querySelectorAll('.ou-local-since-read .ou-local-path')].map(
        (node) => node.textContent,
      );
    assert.deepEqual(shown(), ['second.ts']);
  } finally {
    app.unmount();
  }
});
