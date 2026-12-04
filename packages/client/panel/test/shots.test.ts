/*
 * The Screens block of a local story's chapter: drawn under the chapter's text when the chapter has shots and the host can fetch
 * them, each fetched once, with its caption, what it ran on, the commit and links to the diff lines it shows. Nothing at all
 * for a chapter without shots, and for a host that cannot fetch (the extension).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { waitFor } from '@once-upon-a-diff/test-kit/wait';
import { dom } from './panel-env.ts';
import { fullOptions, pageWorld, story } from './panel-fixtures.ts';
import type { PanelOptions } from '../src/host/context.ts';
import type { ChapterShot, StoryData } from '@once-upon-a-diff/contracts/types';

const { storyOverlay } = await import('../src/shell/overlay/index.ts');
const { document, tick, fire } = dom;

const FORM: ChapterShot = {
  id: 'form',
  file: 'c1-form.png',
  caption: 'The widget form, empty',
  source: 'mocks',
  refs: ['top', 'nope'],
  width: 640,
  height: 400,
  at: 'abc1234def5678',
};

/** The story with `shots` on chapter 1 (its `top` ref is on src/a.ts) and none on chapter 2. */
function withShots(shots: ChapterShot[]): StoryData {
  const input = story();
  input.chapters[0] = { ...input.chapters[0], shots };
  return input;
}

const panelRoot = () =>
  (document.getElementById('once-upon-panel') as HTMLElement).shadowRoot!.querySelector(
    '#ou-panel',
  ) as HTMLElement;
const maybe = (selector: string) => panelRoot().querySelector(selector);
/** Fixed ticks: only for a step after which nothing is awaited; a test that needs something drawn uses `drawn`. */
const settle = async () => {
  for (let i = 0; i < 4; i++) {
    await tick();
  }
};

const drawn = (selector: string) => waitFor(() => maybe(selector), { label: `${selector} drawn` });
// The wait paragraph also shows "Loading the screen…", so wait for the failure text itself.
const failedShot = (id: string) =>
  waitFor(
    () =>
      /could not be loaded/.test(
        maybe(`figure[data-shot="${id}"] .ou-shot-wait`)?.textContent ?? '',
      ),
    { label: `the failed shot ${id}` },
  );

async function mount(input: StoryData, step: number, overrides: Partial<PanelOptions>) {
  const world = pageWorld(input, {});
  const calls: unknown[][] = [];
  const overlay = storyOverlay(
    input,
    { ...fullOptions(calls, overrides), initial: { n: step } },
    world.host,
  );
  await settle();
  return {
    overlay,
    done() {
      overlay.destroy();
      document.getElementById('diff-page')?.remove();
    },
  };
}

const answer = { mime: 'image/png' as const, data: 'QUJD' };

test('a chapter with shots draws a Screens block: the picture from the fetched bytes, caption, source, commit and Shows links', async () => {
  const loads: string[] = [];
  const panel = await mount(withShots([FORM]), 1, {
    shots: {
      load: async (file) => {
        loads.push(file);
        return answer;
      },
    },
  });
  try {
    await drawn('.ou-shots figure[data-shot="form"] img');
    assert.equal(maybe('.ou-shots h3')?.textContent, 'Screens');
    const figure = maybe('.ou-shots figure[data-shot="form"]')!;
    assert.equal(figure.querySelector('figcaption')?.textContent, FORM.caption);
    assert.equal(figure.querySelector('img')?.getAttribute('src'), 'data:image/png;base64,QUJD');
    assert.equal(figure.querySelector('img')?.getAttribute('alt'), FORM.caption);
    const chips = [...figure.querySelectorAll('.ou-ui-chip')].map((chip) => chip.textContent);
    assert.deepEqual(chips, ['mocks', 'abc1234']);
    // only the ref the chapter has is a link, and it is a jump link to its lines
    const links = [...figure.querySelectorAll('.ou-shot-shows code')];
    assert.equal(links.length, 1);
    assert.equal(links[0].getAttribute('data-rel'), 'src/a.ts');
    assert.equal(links[0].getAttribute('data-start'), '1');
    assert.match(figure.querySelector('.ou-shot-shows')!.textContent!, /^Shows: /);
    assert.deepEqual(loads, ['c1-form.png']);
    // under the chapter's text, before the files
    const order = [...panelRoot().querySelectorAll('.ou-md, .ou-shots, .ou-filesbox')].map(
      (node) => node.className.split(' ')[0],
    );
    assert.deepEqual(order.slice(0, 3), ['ou-md', 'ou-shots', 'ou-filesbox']);
  } finally {
    panel.done();
  }
});

test('a chapter without shots draws nothing, fetches nothing, and a step with shots fetches each once however often it is shown', async () => {
  const loads: string[] = [];
  const panel = await mount(withShots([FORM]), 2, {
    shots: {
      load: async (file) => {
        loads.push(file);
        return answer;
      },
    },
  });
  try {
    assert.equal(maybe('.ou-shots'), null);
    assert.deepEqual(loads, []);
    for (const step of [1, 2, 1]) {
      panel.overlay.go(step);
      await settle();
    }
    await drawn('.ou-shots figure[data-shot="form"] img');
    assert.ok(maybe('.ou-shots'), 'step 1 draws the block');
    assert.deepEqual(loads, ['c1-form.png'], 'fetched once, however often the step is shown');
  } finally {
    panel.done();
  }
});

test('a host that cannot fetch shots (no opts.shots) shows no block, even for a chapter that lists them', async () => {
  const panel = await mount(withShots([FORM]), 1, {});
  try {
    assert.equal(maybe('.ou-shots'), null);
  } finally {
    panel.done();
  }
});

test('a shot that cannot be fetched says so, and the others still draw', async () => {
  const second = { ...FORM, id: 'two', file: 'c1-two.png', caption: 'Second', refs: [] };
  const panel = await mount(withShots([FORM, second]), 1, {
    shots: {
      load: async (file) => {
        if (file === FORM.file) {
          throw new Error('404');
        }
        return answer;
      },
    },
  });
  try {
    await drawn('figure[data-shot="two"] img');
    await failedShot('form');
  } finally {
    panel.done();
  }
});

test('a click on the picture opens it large, and closing it goes back to the block', async () => {
  const panel = await mount(withShots([FORM]), 1, { shots: { load: async () => answer } });
  try {
    assert.equal(maybe('.ou-shot-dialog'), null);
    fire((await drawn('.ou-shot-open')) as Element, 'click');
    const dialog = (await waitFor(
      () => {
        const found = maybe('dialog.ou-shot-dialog');
        return found?.hasAttribute('open') ? found : null;
      },
      { label: 'the picture dialog open' },
    )) as Element;
    assert.equal(dialog.querySelector('img')?.getAttribute('src'), 'data:image/png;base64,QUJD');
    fire(dialog, 'close');
    await waitFor(() => maybe('.ou-shot-dialog') === null, { label: 'the dialog closed' });
  } finally {
    panel.done();
  }
});

test('a shot that failed to load is fetched again when the step is shown again', async () => {
  let calls = 0;
  const panel = await mount(withShots([FORM]), 1, {
    shots: {
      load: async () => {
        calls += 1;
        if (calls === 1) {
          throw new Error('404');
        }
        return answer;
      },
    },
  });
  try {
    await failedShot('form');
    panel.overlay.go(2);
    panel.overlay.go(1);
    await drawn('figure[data-shot="form"] img');
    assert.equal(calls, 2);
  } finally {
    panel.done();
  }
});
