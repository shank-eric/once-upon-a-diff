/**
 * Loads the unpacked extension into a throwaway Chromium (Playwright's, in a
 * temp profile; never your own Chrome) and checks it end to end against a
 * bridge on a random port with a temp home:
 *
 *   1. the options page saves the port and token and reaches the bridge
 *   2. on a public GitHub PR's /files and /changes pages (logged out) the
 *      panel docks, filters to a chapter, survives a reload on the same step,
 *      sends a question to the inbox, and hides and comes back on toggle
 *   3. the bridge's local page draws a local diff with the same panel,
 *      filters by chapter, keeps Viewed and a fix-before-push note, and its
 *      Q&A says who answers and keeps collapse, Dismiss and Clear conversation
 *
 *   4. pixel checks (pixels.ts): the panel on the PR page, the local page (story, Q&A, a bridge error), the board,
 *      a toast and a story tag, each in light and dark, against the PNGs in test/browser/pixels/<platform>/
 *
 *   node test/browser/load-test.ts [--pr owner/repo#N] [--headed] [--shots DIR] [--update-snapshots]
 *
 * UPDATE_SNAPSHOTS=1 (or --update-snapshots) rewrites the pixel baselines instead of comparing; a miss writes
 * test-results/pixel-diff/<name>-actual.png and -diff.png.
 *
 * PLAYWRIGHT_BROWSERS_PATH picks where Playwright's Chromium lives
 * (node node_modules/playwright-core/cli.js install chromium).
 */
/* global chrome */ // the service worker's, inside worker.evaluate
import { chromium, type Page } from 'playwright-core';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { readFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { tmp, writeJson, TOKEN, startBridge, runCli, git } from '../helpers.ts';
import { SCHEMES, createPixels, primerRule, type ShotOptions } from './pixels.ts';
import { createLocalStory } from '@once-upon-a-diff/stories/local/index';
import { addShot } from '@once-upon-a-diff/stories/story-shots';
import { indexStory } from '@once-upon-a-diff/stories/placement';
import { pngBytes } from '@once-upon-a-diff/test-kit/png';
import { boardPageUrl, localPageUrl } from '@once-upon-a-diff/state/records/page-links/page-key';
import { beat } from '@once-upon-a-diff/state/records/listeners/listeners';
import { Builds, type Build } from '@once-upon-a-diff/state/queues/requests/builds';
import type { InboxEntry, QuestionEntry } from '@once-upon-a-diff/state/queues/requests/inbox';
import type { LocalNote } from '@once-upon-a-diff/contracts/types';

// The extension package's folder, which the package script passes (this shell never imports the client side).
const EXTENSION_DIR = process.env.EXTENSION_DIR;
if (!EXTENSION_DIR) {
  throw new Error(
    'EXTENSION_DIR is not set: run this through the bridge package script (yarn test:extension / test:expand)',
  );
}
const EXT = path.join(EXTENSION_DIR, '.output/chrome-mv3'); // yarn build's output
const args = process.argv.slice(2);
/** --name's value, true for a bare --name, or the fallback when it isn't given. */
const arg = <F>(name: string, fallback: F): string | true | F => {
  const i = args.indexOf(`--${name}`);
  if (i < 0) {
    return fallback;
  }
  return args[i + 1] && !args[i + 1].startsWith('--') ? args[i + 1] : true;
};
const PR_REF = arg('pr', 'shank-eric/inbox-in-gmail#91') as string; // --pr takes owner/repo#N
const SHOTS = arg('shots', null) as string | null; // --shots takes a folder
if (SHOTS) {
  mkdirSync(SHOTS, { recursive: true });
}
// the pixel shots show commit ids and the board, so neither may carry this machine: fixed git dates and names (the local
// story's shas are then the same every run) and no Claude sessions or checkouts of Eric's for the board to find
process.env.GIT_AUTHOR_DATE = process.env.GIT_COMMITTER_DATE = '2026-10-20T12:00:00Z';
process.env.GIT_AUTHOR_NAME = process.env.GIT_COMMITTER_NAME = 'Snap';
process.env.GIT_AUTHOR_EMAIL = process.env.GIT_COMMITTER_EMAIL = 'snap@example.com';
process.env.CLAUDE_CONFIG_DIR = tmp('claude-config');
process.env.ONCE_UPON_DEV_DIR = tmp('dev-dir');

let failures = 0;
const check = (ok: unknown, what: string) => {
  process.stdout.write(`${ok ? 'ok  ' : 'FAIL'} ${what}\n`);
  if (!ok) {
    failures++;
  }
};
const shot = async (page: Page, name: string) => {
  if (SHOTS) {
    await page.screenshot({ path: path.join(SHOTS, `${name}.png`) });
  }
};

// ---------- pixel checks (see pixels.ts)
const UPDATE = process.env.UPDATE_SNAPSHOTS === '1' || arg('update-snapshots', false) === true;
const pixels = createPixels({ update: UPDATE });
let skippedPixels = false;
/** Text that is a clock or a date, so its pixels change from run to run: painted over in the shot. */
const CLOCKS = [
  '.ou-local-note-head > b + .ou-local-muted', // a note's date (toLocaleString)
  '[data-since]', // Elapsed
  '.ou-fresh .ou-ui-busy .ou-why', // "started 3:42 PM (4 min ago)" in the request line
  // these two have the time in the middle of other text, with no element of its own, so the whole line is painted over
  '.ou-qmeta', // a question's date, with where it was asked and Mark read
  '.ou-rebuilding', // "Rebuilt from chapter 2 at 11:05 AM"
];
const maskClocks = (page: Page) => CLOCKS.map((selector) => page.locator(selector));
/** A note's date is as wide as its digits, and what follows it moves with that: give it a fixed width, so the mask is the same box every run. */
const FIXED_DATE_WIDTH =
  '.ou-local-note-head > b + .ou-local-muted { display: inline-block; width: 12em; overflow: hidden; white-space: nowrap; }';
type Around = (page: Page, scheme: 'light' | 'dark') => Promise<void | (() => Promise<void>)>;
/** The local header names the repo's folder, a random temp one: say `<repo>` in its place for the shot, and put the text back after. */
const hideRepoFolder: Around = async (tab) => {
  const range = tab.locator('.ou-local-top-main > .ou-local-muted');
  const original = await range.evaluate((line) => {
    const text = document.createTreeWalker(line, NodeFilter.SHOW_TEXT).nextNode() as Text;
    const before = text.data;
    text.data = text.data.replace(/^.*? · /, '<repo> · ');
    return before;
  });
  return async () => {
    await range.evaluate((line, before) => {
      (document.createTreeWalker(line, NodeFilter.SHOW_TEXT).nextNode() as Text).data = before;
    }, original);
  };
};
const BACKDROP = { light: '#ffffff', dark: '#0d1117' };
/**
 * Compares the screen (`options.target`'s element, else the viewport) with its baseline, once in light and once in dark
 * (emulated, so the pages' own prefers-color-scheme rules answer). `primer` pins GitHub's Primer palette first (pixels.ts), and
 * `around` sets up and tears down anything else for the shot. A platform with no baselines is skipped, with a line.
 */
const pixel = async (
  page: Page,
  screen: string,
  options: ShotOptions & { primer?: boolean; around?: Around } = {},
) => {
  if (!pixels.active) {
    if (!skippedPixels) {
      skippedPixels = true;
      process.stdout.write(
        `SKIP pixels: no baselines for ${process.platform} (UPDATE_SNAPSHOTS=1 yarn test:extension makes them)\n`,
      );
    }
    return;
  }
  for (const scheme of SCHEMES) {
    await page.emulateMedia({ colorScheme: scheme });
    const reset = options.primer ? await page.addStyleTag({ content: primerRule(scheme) }) : null;
    const undo = await options.around?.(page, scheme);
    const result = await pixels.shot(page, `${screen}-${scheme}`, options);
    check(result.ok, result.line);
    if (undo) {
      await undo();
    }
    await reset?.evaluate((node) => (node as Element).remove());
  }
  await page.emulateMedia({ colorScheme: null });
};
/** The questions dock starts closed: open it so its Ask box can be used. */
const openDock = async (page: Page) => {
  const head = page.locator('#ou-panel .ou-chathead');
  if ((await head.getAttribute('aria-expanded')) !== 'true') {
    await head.click();
  }
};

// ---------- a story for a public PR, made from its real file list
const [, owner, repo, number] = /^([^/]+)\/([^#]+)#(\d+)$/.exec(PR_REF) as RegExpExecArray;
const res = await fetch(
  `https://api.github.com/repos/${owner}/${repo}/pulls/${number}/files?per_page=100`,
  { headers: { Accept: 'application/vnd.github+json' } },
);
if (!res.ok) {
  throw new Error(`GitHub API ${res.status} for ${PR_REF}`);
}
const rels = ((await res.json()) as { filename: string }[]).map((file) => file.filename);
if (rels.length < 2) {
  throw new Error(`${PR_REF} has ${rels.length} files; pick a PR with at least 2`);
}
const half = Math.ceil(rels.length / 2);
const home = tmp('ext-home');
writeJson(path.join(home, 'config.json'), {});
const buildRequests = () =>
  existsSync(path.join(home, 'builds.json'))
    ? Object.values(
        JSON.parse(readFileSync(path.join(home, 'builds.json'), 'utf8')) as Record<string, Build>,
      )
    : [];
const id = `${owner}-${repo}-${number}`;
// the story was told from an older head ('a' x 40); the fake gh says the PR is now at 'b' x 40, with one file changed
const OLD = 'a'.repeat(40);
const NEW = 'b'.repeat(40);
writeJson(path.join(home, id, 'meta.json'), {
  kind: 'github',
  repo: `${owner}/${repo}`,
  number: +number,
  head_oid: OLD,
});
const extra = path.join(home, 'fake-gh-extra.json');
writeJson(extra, {
  [`repos/${owner}/${repo}/pulls/${number}`]: { head: { sha: NEW } },
  [`repos/${owner}/${repo}/compare/${OLD}...${NEW}`]: {
    status: 'ahead',
    ahead_by: 2,
    files: [{ filename: rels[rels.length - 1] }],
  },
});
process.env.ONCE_UPON_FAKE_GH_EXTRA = extra;
writeJson(path.join(home, id, 'chapters.json'), {
  title: `Test story for ${PR_REF}`,
  overview: `### Overview\n\nA test story with ${rels.length} files.`,
  chapters: [
    {
      title: 'Chapter 1: First half',
      narrative: `### Chapter 1: First half\n\nStarts with [${path.basename(rels[0])}](ref:first).`,
      files: rels.slice(0, half),
      refs: [{ id: 'first', path: rels[0] }],
    },
    // rels[0] is listed plainly in both chapters, with no partial flag: it's marked viewed in chapter 2, the last one
    {
      title: 'Chapter 2: Second half',
      narrative: '### Chapter 2: Second half',
      files: [...rels.slice(half), rels[0]],
    },
  ],
});
// a local story too
// localRepo's shape, but one.txt's changed line shares words with its old line, so the local page shows a word mark
const lrepo = tmp('repo');
git(lrepo, 'init', '-q', '-b', 'feature');
writeFileSync(path.join(lrepo, 'one.txt'), 'a\nconst total = one + two;\nc\n');
writeFileSync(path.join(lrepo, 'gone.txt'), 'bye\n');
git(lrepo, 'add', '.');
git(lrepo, 'commit', '-q', '-m', 'base');
const base = git(lrepo, 'rev-parse', 'HEAD');
writeFileSync(path.join(lrepo, 'one.txt'), 'a\nconst total = one + three;\nc\nd\n');
git(lrepo, 'commit', '-q', '-am', 'change one');
mkdirSync(path.join(lrepo, 'lib'));
writeFileSync(path.join(lrepo, 'lib/two.js'), 'export const two = 2;\n');
git(lrepo, 'rm', '-q', 'gone.txt');
git(lrepo, 'add', '.');
git(lrepo, 'commit', '-q', '-m', 'add two');
const lchapters = path.join(tmp('lch'), 'chapters.json');
writeJson(lchapters, {
  title: 'Local test',
  chapters: [
    {
      title: 'Chapter 1: One',
      narrative:
        '### Chapter 1: One\n\nStarts with [one.txt](ref:one).\n\n1. Then [one.txt:2](ref:one-2) and [:3](ref:one-3).\n\n**Files to mark viewed:** [one.txt](ref:one-file).',
      files: ['one.txt', { rel: 'lib/two.js', partial: true, note: 'the export' }],
      comments: [{ path: 'one.txt', line: 2, body: 'Fix B' }],
      refs: [
        { id: 'one', path: 'one.txt' },
        { id: 'one-2', path: 'one.txt', side: 'R', start: 2, end: 2 },
        { id: 'one-3', path: 'one.txt', side: 'R', start: 3, end: 3 },
        { id: 'one-file', path: 'one.txt' },
      ],
    },
    { title: 'Chapter 2: The rest', files: ['lib/two.js', 'gone.txt'], refs: [] },
  ],
});
const local = createLocalStory({ home, repo: lrepo, base, head: 'HEAD', chapters: lchapters });

process.env.ONCE_UPON_GH = fileURLToPath(import.meta.resolve('../fixtures/fake-gh.ts')); // no real GitHub calls from the test bridge
const bridge = await startBridge({ home });
const port = (bridge.server.address() as AddressInfo).port;

const profile = tmp('ext-profile');
const context = await chromium.launchPersistentContext(profile, {
  channel: 'chromium',
  headless: !arg('headed', false),
  viewport: { width: 1500, height: 1000 },
  args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`],
});
try {
  let [worker] = context.serviceWorkers();
  if (!worker) {
    worker = await context.waitForEvent('serviceworker');
  }
  const extId = new URL(worker.url()).host;
  check(
    extId === 'faaibhigocihefldbmdgchcnnclalkmo',
    `extension loaded with its fixed ID (${extId})`,
  );

  // 0. a PR tab opened before the extension is set up
  const early = await context.newPage();
  await early.goto(`https://github.com/${owner}/${repo}/pull/${number}/files`, {
    waitUntil: 'domcontentloaded',
  });
  await early.waitForTimeout(2000);
  check(
    (await early.locator('#once-upon-panel').count()) === 0,
    'no panel before the port and token are set',
  );

  // 1. options page
  const opt = await context.newPage();
  await opt.goto(`chrome-extension://${extId}/options.html`);
  await opt.fill('#port', String(port));
  await opt.fill('#token', TOKEN);
  await opt.click('#test');
  await opt.waitForSelector('#status.ok >> text=Connected', { timeout: 5000 }).catch(() => {});
  check(
    /^Connected to the bridge/.test(await opt.textContent('#status')),
    `Test connection uses the unsaved form values: "${await opt.textContent('#status')}"`,
  );
  await opt.click('button[type=submit]');
  await opt.waitForSelector('#status.ok >> text=Connected', { timeout: 5000 }).catch(() => {});
  check(
    /Connected to the bridge/.test(await opt.textContent('#status')),
    `options page saves settings and reaches the bridge: "${await opt.textContent('#status')}"`,
  );
  await opt.close();
  const late = await early
    .waitForSelector('#once-upon-panel', { state: 'attached', timeout: 5000 })
    .catch(() => null);
  check(
    !!late,
    'a tab opened before setup shows the panel once the settings are saved, without a reload',
  );
  await early.close();

  // 2. GitHub
  const page = await context.newPage();
  const pageBridgeCalls = [];
  page.on('request', (request) => {
    if (request.url().startsWith('http://127.0.0.1')) {
      pageBridgeCalls.push(request.url());
    }
  });
  for (const view of ['files', 'changes']) {
    const url = `https://github.com/${owner}/${repo}/pull/${number}/${view}`;
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    const landed = new URL(page.url()).pathname;
    const host = await page
      .waitForSelector('#once-upon-panel', { timeout: 15000, state: 'attached' })
      .catch(() => null);
    check(!!host, `/${view}: panel docks (landed on ${landed})`);
    if (!host) {
      await shot(page, `github-${view}-nopanel`);
      continue;
    }
    await page.waitForTimeout(2500); // lazy-loaded diffs
    const look = await page.evaluate(() => {
      const panelHost = document.getElementById('once-upon-panel')!;
      return {
        position: getComputedStyle(panelHost.shadowRoot!.getElementById('ou-panel')!).position,
        visibility: getComputedStyle(panelHost).visibility,
        margin: getComputedStyle(document.body).marginRight,
      };
    });
    check(
      look.position === 'fixed' && look.visibility === 'visible' && look.margin !== '0px',
      `/${view}: panel.css and page.css apply on GitHub (${JSON.stringify(look)})`,
    );
    const note = () => page.locator('#ou-panel .ou-count-note').textContent();
    check(/Overview/.test(await note()), `/${view}: starts at the Overview: "${await note()}"`);
    await page.waitForTimeout(800);
    const freshText = await page.locator('#ou-panel .ou-fresh').textContent();
    check(
      /Story is for aaaaaaa; the PR has 2 newer commits \(1 file changed, in chapter 2\)/.test(
        freshText,
      ),
      `/${view}: an out-of-date story says so: "${freshText}"`,
    );
    check(
      (await page
        .locator('#ou-panel ol.ou-map li[data-n="2"] .ou-chg[data-why="story"]')
        .count()) === 1,
      `/${view}: the chapter touched since is marked in the Steps list`,
    );
    await page.waitForTimeout(500);
    check(
      (await page.locator('#ou-panel .ou-light[data-level="warn"]').count()) === 1,
      `/${view}: the status light is amber with no Claude listening: "${((await page.locator('#ou-panel .ou-light').getAttribute('title')) || '').split('\n')[0]}"`,
    );
    check(
      /No Claude session is listening/.test(
        await page.locator('#ou-panel .ou-askhint').textContent(),
      ),
      `/${view}: the Ask box says questions will wait`,
    );
    await page.locator('#ou-panel .ou-next').click();
    await page.waitForTimeout(800);
    const chapterOneNote = await note();
    const hidden = await page.locator('[data-ou-hidden]').count();
    check(
      /chapter 1/.test(chapterOneNote),
      `/${view}: Next goes to chapter 1: "${chapterOneNote!.trim()}"`,
    );
    check(
      hidden > 0,
      `/${view}: other chapter's files and tree rows are hidden (${hidden} elements)`,
    );
    if (view === 'files') {
      const row = await page.locator(`#ou-panel li[data-file="${rels[0]}"]`).textContent();
      check(
        !/comes back|Leave unviewed|Mark viewed/i.test(row) &&
          (await page.locator(`#ou-panel li[data-file="${rels[0]}"] [data-mark-for]`).count()) ===
            0,
        `/${view}: a file listed in two chapters has no tag in the first: "${row}"`,
      );
    }
    // logged out there's no Viewed checkbox: Mark viewed says so and clicks nothing
    const markTry = await page.evaluate(async (rel) => {
      const root = document.getElementById('once-upon-panel')!.shadowRoot!;
      const btn = root.querySelector<HTMLElement>(
        `li[data-file="${CSS.escape(rel)}"] button[data-mark-for]`,
      );
      if (!btn) {
        return null;
      }
      btn.click();
      await new Promise((resolve) => setTimeout(resolve, 200));
      return { label: btn.textContent, msg: root.querySelector('.ou-msg')!.textContent };
    }, rels[1]);
    check(
      !!markTry &&
        markTry.label === 'Mark viewed' &&
        /no Viewed checkbox|isn't loaded/.test(markTry.msg),
      `/${view}: Mark viewed is a button, and logged out it says there's nothing to tick: ${JSON.stringify(markTry)}`,
    );
    // with a Viewed toggle in the file's header (GitHub's shape when logged in), Mark viewed clicks that one toggle, and Viewed ✓ unclicks it
    const markLive = await page.evaluate(
      async ([rel, view]) => {
        const root = document.getElementById('once-upon-panel')!.shadowRoot!;
        const btn = root.querySelector<HTMLElement>(
          `li[data-file="${CSS.escape(rel)}"] button[data-mark-for]`,
        );
        const sha = [
          ...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(rel))),
        ]
          .map((byte) => byte.toString(16).padStart(2, '0'))
          .join('');
        const block =
          view === 'files'
            ? document.querySelector(
                `copilot-diff-entry[data-file-path="${CSS.escape(rel)}"], .file[data-tagsearch-path="${CSS.escape(rel)}"]`,
              )
            : document.getElementById(`diff-${sha}`);
        if (!btn || !block) {
          return { btn: !!btn, block: !!block };
        }
        let clicks = 0;
        let toggle: HTMLInputElement | HTMLButtonElement;
        if (view === 'files') {
          toggle = document.createElement('input');
          toggle.type = 'checkbox';
          toggle.className = 'js-reviewed-checkbox';
        } else {
          toggle = document.createElement('button');
          toggle.textContent = 'Viewed';
          toggle.setAttribute('aria-pressed', 'false');
          toggle.addEventListener('click', () =>
            toggle.setAttribute(
              'aria-pressed',
              String(toggle.getAttribute('aria-pressed') !== 'true'),
            ),
          );
        }
        toggle.addEventListener('click', () => {
          clicks++;
        });
        block.prepend(toggle);
        const listening = () =>
          toggle.matches('input')
            ? (toggle as HTMLInputElement).checked
            : toggle.getAttribute('aria-pressed') === 'true';
        const wait = () => new Promise((resolve) => setTimeout(resolve, 500));
        await wait();
        const before = { label: btn.textContent, on: listening(), clicks };
        btn.click();
        await wait();
        const ticked = { label: btn.textContent, on: listening(), clicks };
        btn.click();
        await wait();
        const unticked = { label: btn.textContent, on: listening(), clicks };
        toggle.remove();
        return { before, ticked, unticked };
      },
      [rels[1], view],
    );
    check(
      !!markLive.before &&
        !markLive.before.on &&
        markLive.before.clicks === 0 &&
        markLive.before.label === 'Mark viewed',
      `/${view}: nothing ticks the toggle before a click: ${JSON.stringify(markLive.before || markLive)}`,
    );
    check(
      !!markLive.ticked &&
        markLive.ticked.on &&
        markLive.ticked.clicks === 1 &&
        markLive.ticked.label === 'Viewed ✓',
      `/${view}: Mark viewed clicks that file's Viewed toggle once and says Viewed ✓: ${JSON.stringify(markLive.ticked)}`,
    );
    check(
      !!markLive.unticked &&
        !markLive.unticked.on &&
        markLive.unticked.clicks === 2 &&
        markLive.unticked.label === 'Mark viewed',
      `/${view}: Viewed ✓ unticks it: ${JSON.stringify(markLive.unticked)}`,
    );
    check(
      (await page.locator('[hidden][data-ou-hid]').count()) > 0,
      `/${view}: hidden files also carry the hidden attribute (for Refined GitHub's alt-click mark-viewed)`,
    );
    // what Refined GitHub's j/k does: set the hash to the next file in page order, hidden or not
    const jumped = await page.evaluate(
      async ([inCh, outCh, chapterOne]: [string, string, string[]]) => {
        const sha = async (text: string) =>
          [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)))]
            .map((byte) => byte.toString(16).padStart(2, '0'))
            .join('');
        location.replace('#diff-' + (await sha(inCh)));
        await new Promise((resolve) => setTimeout(resolve, 100));
        location.replace('#diff-' + (await sha(outCh)));
        await new Promise((resolve) => setTimeout(resolve, 300));
        const ch1 = await Promise.all(chapterOne.map(sha));
        const msg = document
          .querySelector('#once-upon-panel')!
          .shadowRoot!.querySelector('.ou-msg')!.textContent;
        return { inChapter: ch1.includes(location.hash.slice(6, 70)), msg };
      },
      [rels[0], rels[half], rels.slice(0, half)] as [string, string, string[]],
    );
    check(
      jumped.inChapter || /isn't in this chapter/.test(jumped.msg),
      `/${view}: a hash jump onto a hidden file moves on to a chapter file, or says why not (${jumped.inChapter ? 'moved' : jumped.msg})`,
    );
    await shot(page, `github-${view}-chapter1`);
    if (view === 'files') {
      // the hash-jump check just raised a message that the panel clears after 8 s: shoot once it is gone
      await page
        .locator('#ou-panel .ou-msg:empty')
        .waitFor({ state: 'attached', timeout: 15000 })
        .catch(() => {});
      await pixel(page, 'panel-github', {
        target: (tab) => tab.locator('#ou-panel'),
        mask: maskClocks,
        primer: true,
      });
    }
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#once-upon-panel', { timeout: 15000, state: 'attached' });
    await page.waitForTimeout(1500);
    check(
      /chapter 1/.test(await note()),
      `/${view}: a reload comes back on chapter 1: "${(await note())!.trim()}"`,
    );
    // go back to the Overview for the next view
    await page.locator('#ou-panel ol.ou-map li[data-n="0"]').click();
    await page.waitForTimeout(300);
  }

  // Update (new commits) sends a build request with mode 'update', the story's head, and where his reading stopped (nothing read: the story's head)
  await page.locator('#ou-panel .ou-update[data-retell="0"]').click();
  await page.waitForTimeout(600);
  const upd = buildRequests().find((build) => build.mode === 'update');
  check(
    !!upd && upd.base_sha === OLD && upd.number === +number && upd.since_sha === OLD && !upd.retell,
    'Update (new commits) asks for a "Since you read it" chapter from the story\'s head',
  );

  // question, from the GitHub page
  await openDock(page);
  await page.locator('#ou-panel .ou-ask textarea').fill('Why two halves?');
  await page.locator('#ou-panel .ou-ask button').click();
  await page.waitForTimeout(800);
  const inbox = existsSync(path.join(home, 'inbox.jsonl'))
    ? readFileSync(path.join(home, 'inbox.jsonl'), 'utf8')
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line) as InboxEntry)
    : [];
  const question = inbox.find(
    (e): e is QuestionEntry => e.type === 'question' && e.text === 'Why two halves?',
  );
  check(!!question && question.story === id, 'a question from the panel lands in the inbox');
  const positionFile = path.join(home, 'state', id, 'position.json');
  check(
    existsSync(positionFile) &&
      Number.isInteger(JSON.parse(readFileSync(positionFile, 'utf8')).step),
    'the position lands in position.json',
  );
  check(!inbox.some((e) => (e.type as string) === 'position'), 'and not in the inbox');
  if (question) {
    await runCli(home, [
      'answer',
      '--question',
      question.id,
      '--text',
      'Because **two** chapters.',
    ]);
    const answered = await page
      .locator('#ou-panel .ou-questions', { hasText: 'Because two chapters' })
      .waitFor({ timeout: 6000 })
      .then(() => true)
      .catch(() => false);
    check(answered, 'the answer shows in the panel within a tick (5s)');
  }

  // hide with the x, reload, still hidden, toggle brings it back
  await page.locator('#ou-panel .ou-close').click();
  await page.waitForTimeout(300);
  check(
    (await page.locator('#once-upon-panel').count()) === 0 &&
      (await page.locator('[data-ou-hidden]').count()) === 0,
    'x removes the panel and every filter',
  );
  {
    // the toast "Story hidden..." the x just raised goes after 5 s, which is shorter than the two shots: keep a copy of it
    // (same shadow markup and stylesheet) on a fixed backdrop, so its rounded corners don't blend with GitHub's page
    await page.evaluate(async () => {
      const host = [...document.body.children].find((el) =>
        el.shadowRoot?.querySelector('.t[role=status]'),
      ) as HTMLElement;
      const copy = document.createElement('div');
      copy.setAttribute('data-pixel-toast', '');
      copy.attachShadow({ mode: 'open' }).innerHTML = host.shadowRoot!.innerHTML;
      const loaded = Promise.all(
        [...copy.shadowRoot!.querySelectorAll('link')].map(
          (sheet) =>
            new Promise((resolve) => {
              sheet.addEventListener('load', resolve);
              setTimeout(resolve, 3000);
            }),
        ),
      );
      document.body.append(copy);
      host.style.display = 'none';
      const backdrop = document.createElement('div');
      backdrop.setAttribute('data-pixel-backdrop', '');
      backdrop.style.cssText = 'position:fixed;inset:0;z-index:99';
      document.body.append(backdrop);
      await loaded;
    });
    await pixel(page, 'toast', {
      target: (tab) => tab.locator('[data-pixel-toast] .t'),
      primer: true,
      around: async (tab, scheme) => {
        await tab
          .locator('[data-pixel-backdrop]')
          .evaluate((node, color) => (node.style.background = color), BACKDROP[scheme]);
      },
    });
    await page.evaluate(() =>
      document
        .querySelectorAll('[data-pixel-toast], [data-pixel-backdrop]')
        .forEach((node) => node.remove()),
    );
  }
  const filesTag = (tab: Page) =>
    tab
      .locator('[data-ou-files]')
      .evaluate((host) => host.shadowRoot!.textContent!.trim())
      .catch(() => '');
  await page.waitForTimeout(300);
  check(
    /Update queued|Updating/.test(await filesTag(page)),
    `with the panel hidden, the story tag by the title says what the lists say: "${await filesTag(page)}"`,
  );
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(4000);
  check(
    (await page.locator('#once-upon-panel').count()) === 0,
    'a hidden panel stays hidden after a reload',
  );
  await page.bringToFront();
  await worker.evaluate(async () => {
    // what a toolbar click does: send 'toggle' to the active tab
    const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    await chrome.tabs.sendMessage(tab.id as number, { type: 'toggle' });
  });
  await page.waitForTimeout(1500);
  check(
    (await page.locator('#once-upon-panel').count()) === 1,
    'the toolbar toggle brings it back',
  );
  check(
    pageBridgeCalls.length === 0,
    `the GitHub page itself makes no calls to the bridge (${pageBridgeCalls.length}); the service worker does`,
  );

  // the story tag on a PR with no story: Build story -> Queued -> the story turns up -> panel
  const NOSTORY = Number(arg('no-story-pr', 92));
  const newPage = await context.newPage();
  await newPage.goto(`https://github.com/${owner}/${repo}/pull/${NOSTORY}/files`, {
    waitUntil: 'domcontentloaded',
  });
  await newPage
    .waitForSelector('[data-ou-files]', { state: 'attached', timeout: 10000 })
    .catch(() => null);
  check(
    /Build story/.test(await filesTag(newPage)),
    `a PR with no story shows Build story by the title: "${await filesTag(newPage)}"`,
  );
  await newPage.locator('[data-ou-files] button[data-act=build]').click();
  await newPage.waitForTimeout(800);
  check(
    /Queued/.test(await filesTag(newPage)),
    `clicking Build story shows it queued (no session has claimed it yet): "${await filesTag(newPage)}"`,
  );
  const listenText = await newPage
    .locator('#once-upon-listen-notice')
    .evaluate((host) => host.shadowRoot!.textContent)
    .catch(() => '');
  check(
    new RegExp(`No session listening for ${owner}/${repo}`, 'i').test(listenText),
    'and the page says no session is listening for the repo',
  );
  const noticePosition = await newPage
    .locator('#once-upon-listen-notice')
    .evaluate((host) => getComputedStyle(host.shadowRoot!.querySelector('.n')!).position)
    .catch(() => '');
  check(noticePosition === 'fixed', `and the notice has listen-notice.css (${noticePosition})`);
  const breq = buildRequests().find((build) => build.number === NOSTORY);
  check(
    !!breq && breq.url === `https://github.com/${owner}/${repo}/pull/${NOSTORY}`,
    'the build request lands in builds.json',
  );
  const other = await context.newPage();
  await other.goto(`https://github.com/${owner}/${repo}/pull/${NOSTORY}/files`, {
    waitUntil: 'domcontentloaded',
  });
  await other
    .waitForSelector('[data-ou-files]', { state: 'attached', timeout: 10000 })
    .catch(() => null);
  check(/Queued/.test(await filesTag(other)), 'another tab on that PR shows it queued too');
  await other.close();
  writeJson(path.join(home, `${owner}-${repo}-${NOSTORY}`, 'meta.json'), {
    kind: 'github',
    repo: `${owner}/${repo}`,
    number: NOSTORY,
  });
  writeJson(path.join(home, `${owner}-${repo}-${NOSTORY}`, 'chapters.json'), {
    title: 'Built',
    chapters: [{ title: 'Chapter 1: All', files: ['readme.md'] }],
  });
  indexStory(home, `${owner}-${repo}-${NOSTORY}`, path.join(home, `${owner}-${repo}-${NOSTORY}`));
  // the tag looks again every 10s while queued, and status-many's answers can be 5s old
  const built = await newPage
    .waitForSelector('#once-upon-panel', { state: 'attached', timeout: 25000 })
    .catch(() => null);
  check(
    !!built,
    'when the story turns up, the panel opens by itself (looking again every 10s while queued)',
  );
  check(
    (await newPage.locator('[data-ou-files]').count()) === 0 &&
      (await newPage.locator('#once-upon-listen-notice').count()) === 0,
    'and the tag and the notice go away',
  );
  await newPage.locator('#ou-panel .ou-close').click();
  await newPage.waitForTimeout(300);
  check(
    /^Story$/.test(await filesTag(newPage)),
    `with the panel closed, the tag says Story: "${await filesTag(newPage)}"`,
  );
  await newPage
    .locator('[data-ou-files]')
    .evaluate((host) => host.shadowRoot!.querySelector('a')!.click());
  await newPage.waitForTimeout(800);
  check(
    (await newPage.locator('#once-upon-panel').count()) === 1 &&
      new URL(newPage.url()).pathname.endsWith(`/pull/${NOSTORY}/files`),
    'and clicking it brings the panel back on this page',
  );
  await newPage.close();

  // PR list tags: one per PR (Story / Queued / Building… / Build story), one batched lookup, and a notice per repo with no listener
  const list = await context.newPage();
  await list.goto(`https://github.com/${owner}/${repo}/pulls?q=is%3Apr+is%3Amerged`, {
    waitUntil: 'domcontentloaded',
  });
  await list
    .waitForSelector('[data-ou-badge]', { state: 'attached', timeout: 15000 })
    .catch(() => null);
  await list.waitForTimeout(1500);
  const badges = await list.evaluate(() =>
    [...document.querySelectorAll('[data-ou-badge]')].map((host) => ({
      key: host.getAttribute('data-ou-badge'),
      text: host.shadowRoot!.textContent!.replace(/\s+/g, ' ').trim(),
      // story-tag.css applied: the tag is a pill
      styled: getComputedStyle(host.shadowRoot!.querySelector('.b')!).borderTopLeftRadius !== '0px',
    })),
  );
  const byKey = new Map(badges.map((badge) => [badge.key, badge.text]));
  const k = (number: number | string) => `${owner}/${repo}#${number}`.toLowerCase();
  check(badges.length >= 5, `the PR list gets a badge per PR (${badges.length})`);
  check(
    badges.length > 0 && badges.every((badge) => badge.styled),
    'every badge has story-tag.css (a pill)',
  );
  if (byKey.has(k(number))) {
    check(
      /Update queued|Updating/.test(byKey.get(k(number))),
      `the PR whose story is being updated says so: "${byKey.get(k(number))}"`,
    );
  } else {
    process.stdout.write(
      `note: #${number} isn't on the first page of the list, so its "Story" badge wasn't checked\n`,
    );
  }
  check(
    [...byKey.values()].some((text) => /Build story/.test(text)),
    'PRs without a story say "Build story"',
  );
  const target = badges.find((badge) => /Build story/.test(badge.text));
  if (target) {
    await list.locator(`[data-ou-badge="${target.key}"] button[data-act=build]`).click();
    await list.waitForTimeout(800);
    check(
      /Queued/.test(
        await list
          .locator(`[data-ou-badge="${target.key}"]`)
          .evaluate((host) => host.shadowRoot!.textContent),
      ),
      'clicking Build story on the list shows Queued',
    );
    check(
      (await list
        .locator(`[data-ou-badge="${target.key}"]`)
        .evaluate((host) => host.shadowRoot!.querySelectorAll('.b').length)) === 1,
      'one tag per row',
    );
    const number = Number(target.key!.split('#')[1]);
    check(
      buildRequests().some((build) => build.number === number && build.status === 'pending'),
      'and sends the same build request as the PR page',
    );
  }
  const noticeText = await list
    .locator('#once-upon-listen-notice')
    .evaluate((host) => host.shadowRoot!.textContent)
    .catch(() => '');
  check(
    new RegExp(`No session listening for ${owner}/${repo}`, 'i').test(noticeText) &&
      /Start listening/.test(noticeText),
    'the list says once that no session is listening for the repo, with Start listening',
  );
  await shot(list, 'pr-list');
  if (target) {
    // the pill that just went Queued, on a backdrop of its own so its rounded corners don't blend with GitHub's row
    await pixel(list, 'story-tag', {
      target: (tab) => tab.locator(`[data-ou-badge="${target.key}"] .b`),
      primer: true,
      around: async (tab, scheme) => {
        const host = tab.locator(`[data-ou-badge="${target.key}"]`);
        await host.evaluate((node, color) => {
          node.style.background = color;
          // a whole-pixel spot of its own: on GitHub's row the pill sits at a fractional x and y (597.14, 348.77) that move
          // with the row's text and the page above it, and the glyphs are rastered at that offset (31 px differed)
          node.style.cssText += ';position:fixed;left:24px;top:24px;margin:0;z-index:2147483647';
        }, BACKDROP[scheme]);
      },
    });
  }
  await list.close();

  // the PR's Conversation tab: the same single tag next to the title, and the same notice
  const convo = await context.newPage();
  await convo.goto(`https://github.com/${owner}/${repo}/pull/${NOSTORY}`, {
    waitUntil: 'domcontentloaded',
  });
  await convo
    .waitForSelector('[data-ou-convo]', { state: 'attached', timeout: 15000 })
    .catch(() => null);
  const convoTag = await convo
    .locator('[data-ou-convo]')
    .evaluate((host) => ({
      text: host.shadowRoot!.textContent,
      tags: host.shadowRoot!.querySelectorAll('.b').length,
      href: (host.shadowRoot!.querySelector('a') || ({} as Partial<HTMLAnchorElement>)).href || '',
    }))
    .catch(() => null);
  check(
    !!convoTag && /Story/.test(convoTag.text) && convoTag.tags === 1,
    `the Conversation tab gets one story tag by the title (${convoTag && convoTag.text})`,
  );
  check(
    !!convoTag && convoTag.href === `https://github.com/${owner}/${repo}/pull/${NOSTORY}/changes`,
    'and Story links to Files changed, where the panel docks',
  );
  await convo.goto(`https://github.com/${owner}/${repo}/pull/${number}/files`, {
    waitUntil: 'domcontentloaded',
  });
  await convo.waitForTimeout(1500);
  check((await convo.locator('[data-ou-convo]').count()) === 0, 'and only on the Conversation tab');
  await convo.close();

  // a "Since you read it" chapter first: not numbered, the chapters he read keep their numbers, and it links GitHub's diff of its commits
  const commits = await (
    await fetch(`https://api.github.com/repos/${owner}/${repo}/pulls/${number}/commits`, {
      headers: { Accept: 'application/vnd.github+json' },
    })
  ).json();
  const since = {
    from: commits[0].sha,
    to: commits[commits.length - 1].sha,
    commits: commits.length - 1,
  };
  const plan = JSON.parse(readFileSync(path.join(home, id, 'chapters.json'), 'utf8'));
  plan.chapters.unshift({
    key: 'since-test',
    title: 'Since you read it: new commits',
    since,
    narrative: '### Since you read it\n\nThe new commits.',
    files: [rels[rels.length - 1]],
  });
  writeJson(path.join(home, id, 'chapters.json'), plan);
  const sincePage = await context.newPage();
  await sincePage.goto(`https://github.com/${owner}/${repo}/pull/${number}/files`, {
    waitUntil: 'domcontentloaded',
  });
  await sincePage.waitForSelector('#once-upon-panel', { state: 'attached', timeout: 15000 });
  await sincePage.locator('#ou-panel ol.ou-map li[data-n="0"]').click();
  const stepsText = await sincePage.locator('#ou-panel ol.ou-map').textContent();
  check(
    /New Since you read it: new commits/.test(stepsText) &&
      /1\. First half/.test(stepsText) &&
      /2\. Second half/.test(stepsText),
    `the Steps list shows it as New and keeps the old numbers: "${stepsText!.replace(/\s+/g, ' ').trim()}"`,
  );
  await sincePage.locator('#ou-panel ol.ou-map li[data-n="1"]').click();
  const rangeHref = await sincePage
    .locator('#ou-panel .ou-since a')
    .getAttribute('href')
    .catch(() => null);
  check(
    rangeHref ===
      `https://github.com/${owner}/${repo}/pull/${number}/changes/${since.from}..${since.to}`,
    `it links GitHub's diff of just its commits (${rangeHref})`,
  );
  await sincePage.locator('#ou-panel ol.ou-map li[data-n="2"]').click();
  check(
    /Already finished in “Since you read it”/.test(
      await sincePage.locator('#ou-panel .ou-body').textContent(),
    ) || !rels.slice(0, half).includes(rels[rels.length - 1]),
    'a file it lists is finished there, not in the old chapter',
  );
  await sincePage.locator('#ou-panel ol.ou-map li[data-n="3"]').click();
  check(
    /Already finished in “Since you read it”/.test(
      await sincePage.locator('#ou-panel details.ou-filesbox').textContent(),
    ),
    'the old chapter that listed it says it was finished in "Since you read it"',
  );
  await sincePage.goto(rangeHref as string, { waitUntil: 'domcontentloaded' });
  await sincePage.waitForSelector('#once-upon-panel', { state: 'attached', timeout: 15000 });
  await sincePage.waitForTimeout(1500);
  check(
    /“Since you read it”/.test(await sincePage.locator('#ou-panel .ou-count-note').textContent()) &&
      /You're on GitHub's diff of just these commits/.test(
        await sincePage.locator('#ou-panel .ou-since').textContent(),
      ),
    `GitHub's diff of those commits opens on that chapter: "${(await sincePage.locator('#ou-panel .ou-count-note').textContent())!.trim()}"`,
  );
  await sincePage.close();

  // 3. local page
  beat(home, 'load-test', 'waiting');
  const localPage = await context.newPage();
  const errors: string[] = [];
  localPage.on('pageerror', (e) => errors.push(e.message));
  await localPage.goto(localPageUrl(port, local.id, TOKEN));
  await localPage.waitForSelector('#once-upon-panel', { state: 'attached', timeout: 5000 });
  check(
    (await localPage.locator('[role=region][id^="diff-"]').count()) === 3,
    'local page draws 3 file regions',
  );
  // the page saved the key from its link and took it out of the address bar, so the link without a key opens too
  check(!localPage.url().includes('key='), 'the local page drops the key from its address bar');
  const keyless = await context.newPage();
  await keyless.goto(localPageUrl(port, local.id, TOKEN).split('#')[0]);
  await keyless.waitForSelector('#once-upon-panel', { state: 'attached', timeout: 5000 });
  check(
    (await keyless.locator('[role=region][id^="diff-"]').count()) === 3,
    'the keyless local link draws 3 file regions from the saved key',
  );
  await keyless.close();
  await localPage.waitForTimeout(500);
  check(
    (await localPage.locator('#ou-panel .ou-light[data-level="ok"]').count()) === 1,
    `the status light is green with a listener: "${((await localPage.locator('#ou-panel .ou-light').getAttribute('title')) || '').replace(/\n/g, ' | ')}"`,
  );
  check(
    await localPage.locator('#ou-panel .ou-askhint').isHidden(),
    'and the Ask box has no warning',
  );
  // the Overview lists every chapter's drafts, grouped by chapter, with their actions
  const allc = localPage.locator('#ou-panel details.ou-allc');
  check(
    (await allc.count()) === 1 && (await allc.getAttribute('open')) !== null,
    'the Overview lists all drafted comments, open when there are few',
  );
  check(
    /Chapter 1/.test(await allc.locator('.ou-cgh').first().textContent()) &&
      /one\.txt:2/.test(await allc.locator('.ou-where').first().textContent()),
    `grouped by chapter, with file:line: "${(await allc.locator('.ou-where').first().textContent())!.trim()}"`,
  );
  check(
    /Draft, not posted/.test(await allc.locator('.ou-cstate').first().textContent()) &&
      (await allc.locator('[data-draft-act="dismiss"]').count()) === 1,
    "each shows its state and its chapter's actions",
  );
  check(
    (await localPage.locator('#ou-panel [data-draft-act="posted"]').count()) === 0,
    'there is no Mark posted: posted is what gh finds',
  );
  await allc.locator('[data-draft-act="dismiss"]').click();
  await localPage.waitForTimeout(400);
  check(/Show dismissed \(1\)/.test(await allc.textContent()), 'Dismiss works from the Overview');
  await allc.locator('[data-draft-act="restore"]').dispatchEvent('click'); // its row is folded behind Show dismissed
  await localPage.waitForTimeout(400);
  await localPage.locator('#ou-panel .ou-next').click();
  await localPage.waitForTimeout(400);
  const localNote = await localPage.locator('#ou-panel .ou-count-note').textContent();
  check(
    /Showing 2 of 3/.test(localNote),
    `local page filters to chapter 1: "${localNote!.trim()}"`,
  );
  check(
    /Fix before push/.test(await localPage.locator('#ou-panel .ou-body').textContent()),
    'local page labels drafted comments "Fix before push"',
  );
  // drafts: Dismiss hides it behind "Show dismissed", and Restore brings it back
  await localPage.waitForTimeout(400);
  const drafts = () => localPage.locator('#ou-panel .ou-drafts').textContent();
  await localPage.locator('#ou-panel .ou-comment [data-draft-act="dismiss"]').click();
  await localPage.waitForTimeout(400);
  check(
    (await localPage.locator('#ou-panel .ou-comment[data-i="0"]').isHidden()) &&
      /Show dismissed \(1\)/.test(await drafts()),
    'Dismiss hides it behind "Show dismissed"',
  );
  await localPage.locator('#ou-panel [data-draft-show="showDismissed"]').click();
  await localPage.locator('#ou-panel .ou-comment [data-draft-act="restore"]').click();
  await localPage.waitForTimeout(400);
  check(
    await localPage.locator('#ou-panel .ou-comment[data-i="0"] pre').isVisible(),
    'Restore brings the draft back',
  );
  const prog = () => localPage.locator('#ou-panel .ou-progress').textContent();
  check(
    /0 of 1 marked viewed.*still to mark: one\.txt/.test(await prog()),
    `chapter progress lists what's left: "${await prog()}"`,
  );
  check(
    await localPage.evaluate(() => {
      const root = document.getElementById('once-upon-panel')!.shadowRoot!;
      const progress = root.querySelector('.ou-progress');
      return (
        !!progress &&
        progress.closest('.ou-body') &&
        progress.previousElementSibling &&
        progress.previousElementSibling.tagName === 'H3'
      );
    }),
    'the tracker sits right under the chapter heading, not at the top of the panel',
  );
  check(
    (await localPage.locator('#ou-panel details.ou-filesbox[open]').count()) === 0,
    'Files in this chapter starts folded',
  );
  check(
    /1 to mark viewed/.test(
      await localPage.locator('#ou-panel details.ou-filesbox summary').textContent(),
    ),
    `the folded list has a summary: "${(await localPage.locator('#ou-panel details.ou-filesbox summary').textContent())!.trim()}"`,
  );
  await localPage.locator('#ou-panel .ou-next').click();
  await localPage.waitForTimeout(300);
  check(
    /Chapter 1 still has 1 to mark viewed: one\.txt/.test(
      await localPage.locator('#ou-panel .ou-msg').textContent(),
    ),
    'moving on with files left gives a gentle note',
  );
  await localPage.locator('#ou-panel .ou-prev').click();
  await localPage.waitForTimeout(300);
  await localPage.locator('#ou-panel details.ou-filesbox summary').click();
  await localPage.waitForTimeout(300);
  // a line jump whose target moves after the first scroll (as when GitHub renders the files it passes) still ends on the line
  const settled = await localPage.evaluate(async () => {
    const link = document
      .getElementById('once-upon-panel')!
      .shadowRoot!.querySelector<HTMLElement>('.ou-comment code[data-start]')!;
    link.click();
    await new Promise((resolve) => setTimeout(resolve, 60));
    const spacer = document.createElement('div');
    spacer.style.height = '3000px';
    document.querySelector('.ou-local-files')!.prepend(spacer);
    await new Promise((resolve) => setTimeout(resolve, 2600));
    const row = document.querySelector('tr[data-ou-flash]');
    const top = row ? row.getBoundingClientRect().top : null;
    spacer.remove();
    return { top, h: innerHeight };
  });
  check(
    settled.top !== null && settled.top > 0 && settled.top < settled.h,
    `a line jump re-scrolls when the page grows under it, and keeps the highlight (row at ${settled.top && Math.round(settled.top)}px)`,
  );
  // viewed too early: two.js comes back in chapter 2, gone.txt is only chapter 2's
  await localPage.locator('.ou-local-file[data-path="lib/two.js"] .ou-local-viewed').click();
  await localPage.waitForTimeout(500);
  const earlyText = () => localPage.locator('#ou-panel .ou-early-box').textContent();
  check(
    /two\.js is marked viewed, but chapter 2 covers more of it/.test(await earlyText()),
    `marking a "comes back later" file viewed warns in the chapter: "${await earlyText()}"`,
  );
  const twoRow = await localPage.locator('#ou-panel li[data-file="lib/two.js"]').textContent();
  check(
    !/comes back|Leave unviewed|Mark viewed/i.test(twoRow) && /here: the export/.test(twoRow),
    `a file a later chapter finishes has no tag, just its note: "${twoRow}"`,
  );
  check(
    /⚠ viewed early/.test(
      await localPage.locator('#ou-panel li[data-file="lib/two.js"] .ou-viewed').textContent(),
    ),
    'and on its file row',
  );
  await localPage.locator('#ou-panel .ou-all').click();
  await localPage.waitForTimeout(300);
  await localPage.locator('.ou-local-file[data-path="gone.txt"] .ou-local-viewed').click();
  await localPage.waitForTimeout(500);
  check(
    /gone\.txt is marked viewed early: it belongs to chapter 2/.test(await earlyText()),
    "a later chapter's file viewed early is flagged too",
  );
  await localPage.locator('.ou-local-file[data-path="gone.txt"] .ou-local-viewed').click();
  await localPage.locator('.ou-local-file[data-path="lib/two.js"] .ou-local-viewed').click();
  await localPage.locator('#ou-panel .ou-all').click();
  await localPage.waitForTimeout(500);
  check((await earlyText()) === '', 'unmarking them clears the warning');
  // the narrative's Mark viewed goes on a file's last mention in the chapter only; earlier mentions carry nothing
  const onePills = await localPage
    .locator('#ou-panel .ou-md [data-mark-for], #ou-panel .ou-md .ou-filepill')
    .allTextContents();
  check(
    JSON.stringify(onePills) === JSON.stringify(['mark viewed']),
    `one.txt's button is on its last mention, nothing on the earlier ones: ${JSON.stringify(onePills)}`,
  );
  check(
    !/more below/.test(await localPage.locator('#ou-panel .ou-body').textContent()),
    'no "more below" anywhere',
  );
  const oneTag = () => localPage.locator('#ou-panel li[data-file="one.txt"] .ou-why').textContent();
  const oneToggle = () =>
    localPage
      .locator('.ou-local-file[data-path="one.txt"] .ou-local-viewed')
      .getAttribute('aria-pressed');
  const viewedJson = () =>
    existsSync(path.join(home, 'state', local.id, 'viewed.json'))
      ? JSON.parse(readFileSync(path.join(home, 'state', local.id, 'viewed.json'), 'utf8'))
      : {};
  check(
    /^Mark viewed/.test(await oneTag()) &&
      (await oneToggle()) === 'false' &&
      !viewedJson()['one.txt'],
    `a file the chapter finishes has a Mark viewed button, and nothing ticked it: "${await oneTag()}"`,
  );
  await localPage.locator('#ou-panel li[data-file="one.txt"] button[data-mark-for]').click();
  await localPage.waitForTimeout(500);
  check(
    /^Viewed ✓/.test(await oneTag()) && (await oneToggle()) === 'true',
    `clicking Mark viewed ticks the file's own Viewed toggle and says Viewed ✓: "${await oneTag()}"`,
  );
  check(
    await localPage
      .locator('.ou-local-file[data-path="one.txt"]')
      .evaluate((el) => el.classList.contains('ou-local-folded')),
    'and the page folds the file, as its own Viewed click does',
  );
  check(
    JSON.stringify(
      await localPage.locator('#ou-panel .ou-md [data-mark-for]').allTextContents(),
    ) === JSON.stringify(['viewed ✓']),
    "the narrative's button follows it",
  );
  check(!!viewedJson()['one.txt'], 'the bridge keeps the Viewed that Mark viewed set');
  check(
    (await localPage.locator('.ou-local-viewed[aria-pressed="true"]').count()) === 1,
    'Mark viewed ticked only that file',
  );
  check(
    (await localPage
      .locator('#ou-panel li[data-file="one.txt"] .ou-why button.ou-st-viewed')
      .count()) === 1,
    'the panel sees the local Viewed toggle',
  );
  check(
    /✓ All 1 marked viewed/.test(await prog()),
    `ticking the last one completes the chapter: "${await prog()}"`,
  );
  check(
    (await localPage.locator('#ou-panel .ou-stepprog.ou-done[data-prog-for="1"]').count()) === 1,
    'the Steps list shows a check on chapter 1',
  );
  await localPage.waitForTimeout(500);
  const reads = existsSync(path.join(home, 'state', local.id, 'read.json'))
    ? JSON.parse(readFileSync(path.join(home, 'state', local.id, 'read.json'), 'utf8'))
    : {};
  check(
    !!reads.one && reads.one.reason === 'viewed' && /^[0-9a-f]{40}$/.test(reads.one.head_sha || ''),
    `ticking a chapter's last file records it as read, with the range's head (${JSON.stringify(reads.one || null)})`,
  );
  await localPage.locator('#ou-panel .ou-md button[data-mark-for="one.txt"]').click(); // "viewed ✓" unticks it (and the page unfolds it, to reach a line)
  await localPage.waitForTimeout(500);
  check(
    (await oneToggle()) === 'false' &&
      !viewedJson()['one.txt'] &&
      /^Mark viewed/.test(await oneTag()),
    `clicking Viewed ✓ unticks it: "${await oneTag()}"`,
  );
  await localPage.locator('td.ou-local-num[data-line-anchor$="R2"]').first().click();
  await localPage.locator('.ou-local-note-form textarea').fill('Lower-case B');
  await localPage.locator('.ou-local-note-form button[type=submit]').click();
  await localPage.waitForTimeout(400);
  const notes = JSON.parse(readFileSync(path.join(home, 'state', local.id, 'notes.json'), 'utf8'));
  check(notes.length === 1 && notes[0].line === 2, 'a fix-before-push note is kept by the bridge');
  // Add to fix before push: the drafted comment becomes a note, and the draft says it's there
  await localPage.locator('#ou-panel .ou-drafts .ou-comment [data-draft-act="fix"]').click();
  await localPage.waitForTimeout(500);
  const fixState = await localPage
    .locator('#ou-panel .ou-drafts .ou-comment .ou-cstate')
    .first()
    .textContent();
  check(
    /In fix before push · Jump to line 2/.test(fixState) &&
      (await localPage.locator('#ou-panel .ou-drafts [data-draft-act="fix"]').count()) === 0,
    `Add to fix before push turns the draft into "In fix before push": "${fixState}"`,
  );
  const fixNotes = JSON.parse(
    readFileSync(path.join(home, 'state', local.id, 'notes.json'), 'utf8'),
  );
  check(
    fixNotes.length === 2 &&
      fixNotes.some(
        (note: LocalNote) =>
          note.body === 'Fix B' && note.draft && note.path === 'one.txt' && note.line === 2,
      ),
    'it is a real note on that line',
  );
  check(
    /Fix B/.test(await localPage.locator('.ou-local-notes-list').textContent()) &&
      /Fix before push: 2 to send/.test(
        await localPage.locator('.ou-local-notes-toggle').textContent(),
      ),
    "and it shows in the page's checklist",
  );
  // Fix before push in the panel: both notes are drafts until Send hands them over as one request
  const fixBox = () => localPage.locator('#ou-panel .ou-fixes').textContent();
  check(
    /Fix before push \(2\)/.test(await fixBox()) &&
      (await localPage.locator('#ou-panel .ou-fixes [data-fix-act="send"]').textContent()) ===
        'Send 2 notes',
    `the panel lists the notes with Send 2 notes: "${await fixBox()}"`,
  );
  await localPage.locator('#ou-panel .ou-fixes [data-fix-act="send"]').click();
  await localPage.waitForTimeout(500);
  const sentNotes = JSON.parse(
    readFileSync(path.join(home, 'state', local.id, 'notes.json'), 'utf8'),
  );
  const fixRequests = JSON.parse(readFileSync(path.join(home, 'fixes.json'), 'utf8'));
  check(
    sentNotes.every((note: LocalNote) => note.sent) && Object.keys(fixRequests).length === 1,
    'Send makes one fix request of both notes',
  );
  check(
    /2 sent/.test(await fixBox()) &&
      (await localPage.locator('#ou-panel .ou-fixes [data-fix-act="remove"]').count()) === 0 &&
      // sent with no session listening yet reads Queued; the diff's row says whom it waits for
      /Queued for the next Claude session/.test(
        await localPage.locator('.ou-local-note-row').first().textContent(),
      ),
    `sent notes are locked, here and in the diff: "${await fixBox()}"`,
  );
  // "being changed": a session's mark dims the file and names it, until it's done
  const requestId = Object.keys(fixRequests)[0];
  await runCli(home, [
    'working',
    '--request',
    requestId,
    '--files',
    'one.txt:2',
    '--consumer',
    'fixer',
  ]);
  await localPage.waitForTimeout(6000); // the next pulse
  check(
    /Being changed by fixer: one.txt \(line 2\)/.test(
      await localPage.locator('#ou-panel .ou-working').textContent(),
    ) && (await localPage.locator('[data-ou-changing="fixer"]').count()) === 1,
    `a "working" mark shows in the panel and dims the file: "${await localPage.locator('#ou-panel .ou-working').textContent()}"`,
  );
  await runCli(home, ['fixed', '--request', requestId, '--sha', 'abc1234', '--consumer', 'fixer']);
  await localPage.waitForTimeout(6000);
  check(
    (await localPage.locator('[data-ou-changing]').count()) === 0 &&
      /2 fixed/.test(await fixBox()) &&
      /Fixed in abc1234/.test(await fixBox()),
    `fixed clears the mark, and the notes say where they were fixed: "${await fixBox()}"`,
  );
  await shot(localPage, 'local-chapter1');
  // syntax colors come from a dynamic import: wait for a highlighted token, or a slow load would bake plain text in
  await localPage.waitForSelector('.ou-local-code [class*="hljs-"]', {
    state: 'attached',
    timeout: 5000,
  });
  await pixel(localPage, 'local-story', {
    mask: maskClocks,
    style: FIXED_DATE_WIDTH,
    around: hideRepoFolder,
  });
  // a file's header stays pinned under the top bar while its diff scrolls, and lets go at the file's end
  // (a tall spacer in the first shown, open file's body gives the section room to scroll; the reload below drops it)
  const sticky = await localPage.evaluate(async () => {
    const settle = () => new Promise((resolve) => requestAnimationFrame(() => resolve(null)));
    const section = [
      ...document.querySelectorAll<HTMLElement>('.ou-local-file:not(.ou-local-folded)'),
    ].find((el) => el.offsetHeight > 0); // the panel hides the files outside the chapter
    const head = section?.querySelector<HTMLElement>('.ou-local-file-head');
    const body = section?.querySelector<HTMLElement>('.ou-local-file-body');
    const bar = document.querySelector<HTMLElement>('.ou-local-top');
    if (!section || !head || !body || !bar) {
      return null;
    }
    const spacer = document.createElement('div');
    spacer.style.height = '1500px';
    body.append(spacer);
    const barBottom = () => bar.getBoundingClientRect().bottom;
    window.scrollTo({
      top: section.getBoundingClientRect().top + window.scrollY + 300,
      behavior: 'instant',
    });
    await settle();
    const pinned = {
      position: getComputedStyle(head).position,
      sectionTop: section.getBoundingClientRect().top,
      headTop: head.getBoundingClientRect().top,
      barBottom: barBottom(),
    };
    window.scrollTo({
      top: section.getBoundingClientRect().bottom + window.scrollY + 200,
      behavior: 'instant',
    });
    await settle();
    const past = { headTop: head.getBoundingClientRect().top, barBottom: barBottom() };
    spacer.remove();
    window.scrollTo({ top: 0, behavior: 'instant' });
    return { pinned, past };
  });
  check(
    sticky !== null &&
      sticky.pinned.position === 'sticky' &&
      sticky.pinned.sectionTop < 0 &&
      Math.abs(sticky.pinned.headTop - sticky.pinned.barBottom) <= 2, // 58px, as the tree's, under a bar a pixel taller
    `a file header stays pinned under the top bar while its diff scrolls: ${JSON.stringify(sticky)}`,
  );
  check(
    sticky !== null && sticky.past.headTop < sticky.past.barBottom - 1,
    'and lets go once the file has scrolled past',
  );
  await localPage.reload();
  await localPage.waitForSelector('#once-upon-panel', { state: 'attached', timeout: 5000 });
  await localPage.waitForTimeout(300);
  check(
    /chapter 1/.test(await localPage.locator('#ou-panel .ou-count-note').textContent()),
    'local page comes back on chapter 1 after a reload',
  );
  check(
    (await localPage.locator('#ou-panel details.ou-filesbox[open]').count()) === 1,
    'an opened files list stays open after a reload',
  );
  check(
    (await localPage.locator('.ou-local-note-row').count()) === 2,
    'the notes (his own and the added draft) are still on the line after a reload',
  );
  check(
    /In fix before push · fixed in abc1234/.test(
      await localPage.locator('#ou-panel .ou-drafts').textContent(),
    ),
    'and the draft still says In fix before push, fixed in its commit',
  );
  // a jump link is reachable by keyboard: Tab focuses it, Enter jumps as a click does
  const jumpLink = localPage.locator('#ou-panel .ou-body [data-rel][tabindex="0"]').first();
  await jumpLink.focus();
  check(
    await jumpLink.evaluate((el) => (el.getRootNode() as ShadowRoot).activeElement === el),
    'a file jump link takes focus',
  );
  await localPage.keyboard.press('Enter');
  await localPage.waitForTimeout(300);
  check(
    (await localPage.locator('[data-ou-flash]').count()) > 0,
    'Enter on a jump link jumps to the file (it flashes)',
  );
  // Q&A: who answers, Answered by, collapse, Dismiss with Undo, and Clear conversation, all kept by the bridge
  const askWho = () => localPage.locator('#ou-panel .ou-askwho').textContent();
  const qaCount = (selector = '.ou-qa') =>
    localPage.locator(`#ou-panel .ou-questions ${selector}`).count();
  const reloadPanel = async () => {
    await localPage.reload();
    await localPage.waitForSelector('#once-upon-panel', { state: 'attached', timeout: 5000 });
    await localPage.waitForTimeout(800);
  };
  beat(home, 'load-test', 'waiting');
  await reloadPanel();
  check(
    /Answered by load-test \(listening for everything\)/.test(await askWho()),
    `the line under the Ask box says who answers: "${(await askWho())!.trim()}"`,
  );
  beat(home, 'api-10', 'waiting', { story: local.id });
  const storyTook = await localPage
    .locator('#ou-panel .ou-askwho', {
      hasText: 'api-10, the session listening for this story',
    })
    // attached, not visible: the line is in the Ask dock's foot, which is folded (display: none) until openDock below
    .waitFor({ state: 'attached', timeout: 8000 })
    .then(() => true)
    .catch(() => false);
  check(
    storyTook,
    `a story listener takes over on the next pulse, and the line says so: "${(await askWho())!.trim()}"`,
  );
  await openDock(localPage);
  await localPage.locator('#ou-panel .ou-ask textarea').fill('Why B?');
  await localPage.locator('#ou-panel .ou-ask button').click();
  await localPage.waitForTimeout(800);
  const localQuestion = readFileSync(path.join(home, 'inbox.jsonl'), 'utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line) as InboxEntry)
    .find((entry) => entry.type === 'question' && entry.text === 'Why B?');
  check(!!localQuestion, 'a question from the local page lands in the inbox');
  if (localQuestion) {
    await runCli(home, [
      'answer',
      '--question',
      localQuestion.id,
      '--text',
      'Because B.',
      '--consumer',
      'api-10',
    ]);
    const answeredBy = await localPage
      .locator('#ou-panel .ou-questions', { hasText: 'Answered by api-10' })
      .waitFor({ timeout: 7000 })
      .then(() => true)
      .catch(() => false);
    check(answeredBy, 'the answer says which session gave it');
    // the thread is the whole story's: moving to another step keeps it, labelled with its step, and the dock keeps
    // its height and the typed draft
    {
      const heightOf = () =>
        localPage
          .locator('#ou-panel .ou-chat')
          .evaluate((el) => (el as HTMLElement).style.getPropertyValue('--ou-chat-h'));
      const heightBefore = await heightOf();
      await localPage.locator('#ou-panel .ou-ask textarea').fill('A half-typed question');
      const hereBefore = await qaCount('.ou-qa-here');
      const forward = await localPage.locator('#ou-panel .ou-next').isEnabled();
      const step = (direction: 'next' | 'prev') =>
        localPage.locator(`#ou-panel .ou-${direction}`).click();
      await step(forward ? 'next' : 'prev');
      await localPage.waitForTimeout(400);
      check(
        (await qaCount()) === 1 && (await qaCount('.ou-qa-here')) === 1 - hereBefore,
        'moving to another step keeps the question in the list, marked only on its own step',
      );
      check(
        /chapter|overview/i.test(
          await localPage.locator('#ou-panel .ou-qa .ou-qmeta').textContent(),
        ),
        'and each question says which step it was asked on',
      );
      check(
        (await heightOf()) === heightBefore &&
          (await localPage.locator('#ou-panel .ou-ask textarea').inputValue()) ===
            'A half-typed question',
        'the dock keeps its height and the typed draft across the step change',
      );
      await localPage.locator('#ou-panel .ou-ask textarea').fill('');
      await step(forward ? 'prev' : 'next');
      await localPage.waitForTimeout(300);
    }
    await localPage.locator('#ou-panel .ou-questions').scrollIntoViewIfNeeded();
    await shot(localPage, 'local-qa');
    // the answer counts as read a moment after it is in view, and the dock's header changes with it: wait for that
    await localPage
      .locator('#ou-panel .ou-unread')
      .waitFor({ state: 'detached', timeout: 15000 })
      .catch(() => {});
    await pixel(localPage, 'local-qa', {
      target: (tab) => tab.locator('#ou-panel'),
      mask: maskClocks,
    });
    await localPage.locator('#ou-panel .ou-qa [data-qa-act="collapse"]').click();
    check(
      (await qaCount('.ou-qa-collapsed')) === 1 && (await qaCount('.ou-a')) === 0,
      'collapse folds an exchange to its question',
    );
    await reloadPanel();
    check((await qaCount('.ou-qa-collapsed')) === 1, 'and it stays collapsed after a reload');
    await localPage.locator('#ou-panel .ou-qa [data-qa-act="dismiss"]').click();
    check(
      (await qaCount()) === 0 &&
        /Dismissed 1 question/.test(await localPage.locator('#ou-panel .ou-qundo').textContent()),
      'Dismiss hides it, with Undo',
    );
    await localPage.locator('#ou-panel [data-qa-act="undo"]').click();
    await localPage.waitForTimeout(300);
    check((await qaCount()) === 1, 'Undo brings it back');
    await localPage.locator('#ou-panel [data-qa-act="clear"]').click();
    await localPage.waitForTimeout(300);
    check(
      (await qaCount()) === 0 &&
        /Show dismissed \(1\)/.test(
          await localPage.locator('#ou-panel .ou-questions').textContent(),
        ),
      'Clear conversation dismisses every question, behind Show dismissed',
    );
    await reloadPanel();
    await localPage.waitForTimeout(5500);
    check(
      (await qaCount()) === 0 &&
        /Show dismissed \(1\)/.test(
          await localPage.locator('#ou-panel .ou-questions').textContent(),
        ),
      'a cleared conversation stays cleared after a reload and the next poll',
    );
    await localPage.locator('#ou-panel [data-qa-act="show-dismissed"]').click();
    await localPage.locator('#ou-panel .ou-qa-dismissed [data-qa-act="restore"]').click();
    await localPage.waitForTimeout(300);
    check(
      (await qaCount()) === 1 && (await qaCount('.ou-qa-dismissed')) === 0,
      'Show dismissed, then Restore, brings one back',
    );
  }
  // Rebuild from here: chapter 2's box asks what should change, queues a rebuild_from request, and the line under the
  // toolbar follows it to Rebuilt
  {
    await localPage.locator('#ou-panel ol.ou-map li[data-n="2"]').click();
    await localPage.locator('#ou-panel .ou-rebuild-open').click();
    check(
      /Chapter 1 stays exactly as it is/.test(
        await localPage.locator('#ou-panel .ou-rebuild-form').textContent(),
      ),
      'Rebuild from here says what it keeps',
    );
    await localPage.locator('#ou-panel .ou-rebuild-form textarea').fill('Tell gone.txt first');
    await localPage.locator('#ou-panel .ou-rebuild-form button[type="submit"]').click();
    await localPage.waitForTimeout(500);
    const asked = buildRequests().find((build) => build.story === local.id);
    check(
      !!asked &&
        asked.mode === 'rebuild_from' &&
        asked.from_step === 2 &&
        asked.guidance === 'Tell gone.txt first' &&
        asked.kind === 'local',
      `Queue rebuild sends a rebuild_from request for chapter 2 with the guidance: ${JSON.stringify(asked && { mode: asked.mode, from_step: asked.from_step, guidance: asked.guidance })}`,
    );
    const rebuildLine = () => localPage.locator('#ou-panel .ou-rebuilding').textContent();
    check(
      /^Rebuild from chapter 2 queued/.test(await rebuildLine()),
      `the panel says it's queued: "${await rebuildLine()}"`,
    );
    await localPage.locator('#ou-panel ol.ou-map li[data-n="0"]').click();
    check(
      (await localPage.locator('#ou-panel .ou-rebuild-open').textContent()) === 'Rebuild queued' &&
        (await localPage.locator('#ou-panel .ou-rebuild-open').isDisabled()),
      'and Rebuild story on the Overview waits for it',
    );
    new Builds(home).done(asked!.id, { note: 'Re-told from chapter 2.' });
    await localPage.waitForTimeout(6000);
    check(
      /^Rebuilt from chapter 2 at .*Re-told from chapter 2\.$/.test(await rebuildLine()),
      `the pulse brings Rebuilt: "${await rebuildLine()}"`,
    );
    await localPage.locator('#ou-panel ol.ou-map li[data-n="1"]').click(); // back where the next checks read
  }
  // Claude rewrites chapters.json: the panel's pulse redraws it open, and the page's own poll while it's closed
  const localFile = path.join(local.dir, 'chapters.json');
  const rewrite = (word: string) => {
    const data = JSON.parse(readFileSync(localFile, 'utf8'));
    data.chapters[0].narrative += `\n\n${word}`;
    writeJson(localFile, data);
  };
  rewrite('Redrawn-open.');
  await localPage.waitForTimeout(6500);
  check(
    /Redrawn-open/.test(await localPage.locator('#ou-panel .ou-body').textContent()),
    'the local page redraws an open panel when chapters.json changes (its pulse)',
  );
  await localPage.locator('#ou-panel .ou-close').click();
  rewrite('Redrawn-closed.');
  await localPage.waitForTimeout(6500);
  await localPage.locator('.ou-local-reopen').click();
  await localPage.waitForTimeout(300);
  check(
    /Redrawn-closed/.test(await localPage.locator('#ou-panel .ou-body').textContent()),
    'and picks up a change made while the panel was closed',
  );
  check(
    errors.length === 0,
    `no page errors on the local page${errors.length ? `: ${errors.join('; ')}` : ''}`,
  );
  await localPage.close();

  // 4. the bridge's other pages, for the pixel checks
  {
    // the agent board: the two test stories and no agents (the bridge has no ledger, no sessions)
    const boardPage = await context.newPage();
    await boardPage.goto(boardPageUrl(port, TOKEN));
    await boardPage.waitForSelector('#ou-board-app :not(.ou-local-loading)', { timeout: 5000 });
    await boardPage
      .locator('#ou-board-app', { hasText: 'scanning' })
      .waitFor({ state: 'detached', timeout: 10000 })
      .catch(() => {});
    await boardPage.waitForTimeout(500);
    // ages ("1m", "2m ago", "just now") are text in the middle of a card's lines: paint over the lines that carry one
    await pixel(boardPage, 'board', {
      mask: (tab) => [tab.getByText(/\b(\d+[smhd]|now)\b/)],
    });
    await boardPage.close();
    // the local page when the bridge can't be reached: the status light goes red and its list says so
    const errPage = await context.newPage();
    await errPage.route(/\/status(\?|$)/, (route) => route.abort());
    await errPage.goto(localPageUrl(port, local.id, TOKEN));
    await errPage
      .locator('.ou-local-reopen')
      .click({ timeout: 1000 })
      .catch(() => {}); // the panel was left closed
    await errPage.waitForSelector('#ou-panel .ou-light[data-level="error"]', { timeout: 10000 });
    await errPage.locator('#ou-panel .ou-light').click();
    await pixel(errPage, 'local-error', {
      target: (tab) => tab.locator('#ou-panel'),
      mask: maskClocks,
    });
    await errPage.close();

    // Expand on the local page (after the pixel shots, so its story is on no screenshot): a long file with two changes far
    // apart, drawn with git's three lines of context, opens up to the whole file through the bridge's lines route
    const lines = (change: number[]) =>
      Array.from(
        { length: 60 },
        (_, i) => `line ${i + 1}${change.includes(i + 1) ? ' changed' : ''}`,
      );
    const xrepo = tmp('expand-repo');
    git(xrepo, 'init', '-q', '-b', 'feature');
    writeFileSync(path.join(xrepo, 'long.txt'), `${lines([]).join('\n')}\n`);
    git(xrepo, 'add', '.');
    git(xrepo, 'commit', '-q', '-m', 'base');
    const xbase = git(xrepo, 'rev-parse', 'HEAD');
    writeFileSync(path.join(xrepo, 'long.txt'), `${lines([10, 50]).join('\n')}\n`);
    git(xrepo, 'commit', '-q', '-am', 'two changes');
    const xchapters = path.join(tmp('xch'), 'chapters.json');
    writeJson(xchapters, {
      title: 'Expand',
      chapters: [{ title: 'Chapter 1', narrative: 'Both.', files: ['long.txt'], refs: [] }],
    });
    const expandStory = createLocalStory({
      home,
      repo: xrepo,
      base: xbase,
      head: 'HEAD',
      chapters: xchapters,
    });
    const xpage = await context.newPage();
    const xerrors: string[] = [];
    xpage.on('pageerror', (e) => xerrors.push(e.message));
    await xpage.goto(localPageUrl(port, expandStory.id, TOKEN));
    await xpage.waitForSelector('.ou-local-file[data-path="long.txt"]', { timeout: 5000 });
    const file = xpage.locator('.ou-local-file[data-path="long.txt"]');
    const rowCount = () => file.locator('tr.ou-local-line').count();
    check(
      (await rowCount()) === 16 && (await file.locator('[data-expand]').count()) > 0,
      `a long file shows its two hunks with Expand buttons (${await rowCount()} lines)`,
    );
    await file.locator('tr.ou-local-hunk').nth(1).locator('[data-expand="up"]').click();
    await xpage.waitForTimeout(500);
    check(
      (await file.locator('td.ou-local-num[data-side="R"][data-line="27"]').count()) === 1 &&
        (await file.locator('td.ou-local-num[data-side="R"][data-line="26"]').count()) === 0,
      'Expand up 20 adds the twenty lines above the second hunk',
    );
    await file.locator('tr.ou-local-hunk').nth(1).locator('[data-expand="all"]').click();
    await xpage.waitForTimeout(500);
    check(
      (await file.locator('tr.ou-local-hunk:not(.ou-local-gap)').count()) === 1 &&
        (await file.locator('td.ou-local-num[data-side="R"][data-line="30"]').count()) === 1,
      'Expand all joins the two hunks into one',
    );
    await file.locator('.ou-local-gap [data-expand="all"]').click();
    await xpage.waitForTimeout(500);
    check(
      (await rowCount()) === 56 && (await file.locator('.ou-local-gap').count()) === 0,
      `Expand to end shows lines 7 to 60 (${await rowCount()} lines) and the end row goes`,
    );
    check(
      xerrors.length === 0,
      `no page errors on the expanded page${xerrors.length ? `: ${xerrors.join('; ')}` : ''}`,
    );
    await xpage.close();

    // Screens: a chapter's screenshots under its text, on a story of its own so the shots above are of stories without them. Its two
    // PNGs go in through addShot, as the story folder keeps them. Last, so the board's shot above has not seen this story.
    const srepo = tmp('shots-repo');
    git(srepo, 'init', '-q', '-b', 'feature');
    writeFileSync(path.join(srepo, 'form.txt'), 'one\n');
    git(srepo, 'add', '.');
    git(srepo, 'commit', '-q', '-m', 'base');
    const sbase = git(srepo, 'rev-parse', 'HEAD');
    writeFileSync(path.join(srepo, 'form.txt'), 'one\ntwo\n');
    git(srepo, 'commit', '-q', '-am', 'a second line');
    const schapters = path.join(tmp('sch'), 'chapters.json');
    const shotOf = (id: string, caption: string, extra = {}) => ({
      id,
      file: `${id}.png`,
      caption,
      source: 'mocks',
      width: 480,
      height: 300,
      at: 'abc1234def56',
      ...extra,
    });
    writeJson(schapters, {
      title: 'Screens',
      chapters: [
        {
          title: 'Chapter 1: The form',
          narrative: '### Chapter 1: The form\n\nThe form gets [a second line](ref:line).',
          files: ['form.txt'],
          refs: [{ id: 'line', path: 'form.txt', start: 2, end: 2, label: 'the second line' }],
          shots: [
            shotOf('form-empty', 'The form before anything is typed', { refs: ['line'] }),
            shotOf('form-filled', 'The form with two lines', { refs: ['line'] }),
          ],
        },
        { title: 'Chapter 2: Nothing to see', narrative: 'No screen.', files: [], refs: [] },
      ],
    });
    // the shot files are in shots/ before the chapters name them: publishing refuses a shot whose file is missing
    const shotsArgs = { home, repo: srepo, base: sbase, head: 'HEAD' };
    const shotsDraft = createLocalStory(shotsArgs);
    const shotsSource = tmp('shots-src');
    for (const [id, tint] of [
      ['form-empty', [235, 240, 250]],
      ['form-filled', [70, 150, 110]],
    ] as const) {
      writeFileSync(path.join(shotsSource, `${id}.png`), pngBytes(480, 300, [...tint]));
      addShot(shotsDraft.dir, path.join(shotsSource, `${id}.png`), `${id}.png`);
    }
    const shotsStory = createLocalStory({ ...shotsArgs, id: shotsDraft.id, chapters: schapters });
    const spage = await context.newPage();
    const serrors: string[] = [];
    spage.on('pageerror', (e) => serrors.push(e.message));
    await spage.goto(localPageUrl(port, shotsStory.id, TOKEN));
    await spage.waitForSelector('#ou-panel ol.ou-map li[data-n="1"]', { timeout: 5000 });
    await spage.locator('#ou-panel ol.ou-map li[data-n="1"]').click();
    await spage.waitForSelector('#ou-panel .ou-shots figure img', { timeout: 5000 });
    check(
      (await spage.locator('#ou-panel .ou-shots figure img').count()) === 2 &&
        (await spage
          .locator('#ou-panel .ou-shots figure img')
          .evaluateAll((images) =>
            images.every((image) => (image as HTMLImageElement).naturalWidth === 480),
          )),
      "the chapter's two screens come from the bridge and decode",
    );
    await pixel(spage, 'local-shots', {
      target: (tab) => tab.locator('#ou-panel'),
      mask: maskClocks,
      around: async (tab) => {
        await tab.locator('#ou-panel .ou-shots').scrollIntoViewIfNeeded();
      },
    });
    await spage.locator('#ou-panel ol.ou-map li[data-n="2"]').click();
    await spage.waitForSelector('#ou-panel .ou-body');
    check(
      (await spage.locator('#ou-panel .ou-shots').count()) === 0,
      'a chapter with no shots has no Screens block',
    );
    check(
      serrors.length === 0,
      `no page errors on the screens page${serrors.length ? `: ${serrors.join('; ')}` : ''}`,
    );
    await spage.close();
  }
} finally {
  await context.close();
  await bridge.close();
}
process.stdout.write(failures ? `\n${failures} check(s) failed\n` : '\nall checks passed\n');
process.exitCode = failures ? 1 : 0;
