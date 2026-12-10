// `once-upon story shoot` through runVerb with a fake shooter (no browser, no app, no spawn): shots land in shots/, the limits
// refuse the 4th shot of a chapter and the 13th of a story, an unchanged-UI fix round shoots nothing, an old sha that is gone
// re-shoots, and the verb holds the browser lane of the heavy lock only while it launches.
import { after, afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { pngBytes } from '@once-upon-a-diff/test-kit/png';
import { setShootDeps, type ShootDeps } from '@once-upon-a-diff/stories/story-shoot';
import { runVerb, tmp, writeJson } from './helpers.ts';

const git = (repo: string, ...args: string[]) =>
  execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], {
    encoding: 'utf8',
  }).trim();

let home: string;
let repo: string;
let dir: string;
let storyDir: string;
let launches: number;
let lockHeldWhileLaunching: boolean[];
let alerts: Record<string, string>;
let statuses: Record<string, number>;
let width: number;
const original = setShootDeps({
  launch: async () => assert.fail('unset'),
  withLock: async (_name, _lane, work) => work(),
});

const lockFile = () => `${process.env.ONCE_UPON_HEAVY_LOCK}-browser`;

beforeEach(() => {
  home = tmp('shoot-home');
  repo = tmp('shoot-repo');
  dir = tmp('shoot-dir');
  storyDir = tmp('shoot-story');
  launches = 0;
  lockHeldWhileLaunching = [];
  alerts = {};
  statuses = {};
  width = 1280;
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'remote', 'add', 'origin', 'https://github.com/acme/widgets.git');
  mkdirSync(path.join(repo, 'ui'));
  writeFileSync(path.join(repo, 'ui/a.tsx'), 'a');
  writeFileSync(path.join(repo, 'ui/b.tsx'), 'b');
  writeFileSync(path.join(repo, 'notes.md'), 'n');
  git(repo, 'add', '.');
  git(repo, 'commit', '-q', '-m', 'one');
  writeJson(path.join(home, 'config.json'), {
    repos: {
      'acme/widgets': { screens: { start: 'true', ready: 'http://x.test/', source: 'mocks' } },
    },
  });
  const deps: ShootDeps = {
    withLock: original.withLock,
    launch: async () => {
      launches += 1;
      lockHeldWhileLaunching.push(existsSync(lockFile()));
      return {
        close: async () => undefined,
        shoot: async (request) => {
          const file = path.join(tmp('shoot-png'), 'x.png');
          writeFileSync(file, pngBytes(width, 50));
          return {
            file,
            status: statuses[request.url] ?? 200,
            alerts: alerts[request.url] ?? '',
          };
        },
      };
    },
  };
  setShootDeps(deps);
});

afterEach(() => setShootDeps(original));
after(() => setShootDeps(original));

function plan(chapters: { key: string; files?: string[]; shots?: unknown[] }[]) {
  writeJson(path.join(dir, 'chapters.json'), {
    chapters: chapters.map((chapter) => ({
      key: chapter.key,
      title: chapter.key,
      files: (chapter.files ?? ['ui/a.tsx']).map((rel) => ({ rel })),
      ...(chapter.shots ? { shots: chapter.shots } : {}),
    })),
  });
}
const screensFor = (key: string, count: number) =>
  Array.from({ length: count }, (_, i) => ({
    id: `s${i + 1}`,
    caption: `screen ${i + 1}`,
    url: `/${key}/${i + 1}`,
  }));
const shoot = () =>
  runVerb(home, ['story', 'shoot', '--dir', dir, '--repo', repo, '--story-dir', storyDir]);
const chapters = () =>
  JSON.parse(readFileSync(path.join(dir, 'chapters.json'), 'utf8')).chapters as {
    key: string;
    shots?: { id: string; file?: string; at?: string; source: string; width: number }[];
  }[];
const gaps = () => readFileSync(path.join(dir, 'screens-gaps.md'), 'utf8');

describe('story shoot', () => {
  it('puts shots in shots/ and in chapters.json, holding the browser lane only while it launches', async () => {
    plan([{ key: 'one' }]);
    writeJson(path.join(dir, 'screens.json'), { one: screensFor('one', 2) });
    const result = await shoot();
    assert.equal(result.code, 0, result.stderr);
    assert.ok(existsSync(path.join(storyDir, 'shots/one-s1.png')));
    assert.ok(existsSync(path.join(storyDir, 'shots/one-s2.png')));
    const [chapter] = chapters();
    assert.deepEqual(
      chapter.shots?.map((shot) => shot.id),
      ['s1', 's2'],
    );
    assert.equal(chapter.shots?.[0].at, git(repo, 'rev-parse', 'HEAD'));
    assert.equal(chapter.shots?.[0].source, 'mocks');
    assert.equal(chapter.shots?.[0].width, 1280);
    assert.deepEqual(lockHeldWhileLaunching, [true]);
    assert.equal(existsSync(lockFile()), false);
  });

  it('shoots a chapter whose key has spaces and capitals, under a shot-safe file name', async () => {
    plan([{ key: 'The loader' }]);
    writeJson(path.join(dir, 'screens.json'), { 'The loader': screensFor('loader', 1) });
    const result = await shoot();
    assert.equal(result.code, 0, result.stderr);
    assert.ok(existsSync(path.join(storyDir, 'shots/the-loader-s1.png')));
    assert.equal(chapters()[0].shots?.[0].file, 'the-loader-s1.png');
    assert.equal(gaps(), '');
  });

  it('refuses the 4th shot of a chapter', async () => {
    plan([{ key: 'one' }]);
    writeJson(path.join(dir, 'screens.json'), { one: screensFor('one', 4) });
    assert.equal((await shoot()).code, 0);
    assert.equal(chapters()[0].shots?.length, 3);
    assert.ok(!existsSync(path.join(storyDir, 'shots/one-s4.png')));
    assert.match(gaps(), /one\/s4: a chapter holds at most 3/);
  });

  it('refuses the 13th shot of a story', async () => {
    const keys = ['a', 'b', 'c', 'd', 'e'];
    plan(keys.map((key) => ({ key })));
    writeJson(
      path.join(dir, 'screens.json'),
      Object.fromEntries(keys.map((key) => [key, screensFor(key, 3)])),
    );
    assert.equal((await shoot()).code, 0);
    const total = chapters().reduce((sum, chapter) => sum + (chapter.shots?.length ?? 0), 0);
    assert.equal(total, 12);
    assert.match(gaps(), /e\/s3: a story holds at most 12/);
    assert.ok(!existsSync(path.join(storyDir, 'shots/e-s3.png')));
  });

  it('shoots nothing for an unchanged UI, and only the chapter whose file changed', async () => {
    plan([
      { key: 'one', files: ['ui/a.tsx'] },
      { key: 'two', files: ['ui/b.tsx'] },
    ]);
    writeJson(path.join(dir, 'screens.json'), {
      one: screensFor('one', 1),
      two: screensFor('two', 1),
    });
    await shoot();
    assert.equal(launches, 1);
    const before = readFileSync(path.join(storyDir, 'shots/one-s1.png'));
    writeFileSync(path.join(repo, 'notes.md'), 'changed');
    git(repo, 'commit', '-q', '-am', 'docs only');
    const second = await shoot();
    assert.equal(second.code, 0);
    assert.equal(launches, 1, 'no app or browser for an unchanged UI');
    assert.match(second.stderr, /unchanged UI, not re-shot/);
    assert.deepEqual(readFileSync(path.join(storyDir, 'shots/one-s1.png')), before);
    writeFileSync(path.join(repo, 'ui/b.tsx'), 'b2');
    git(repo, 'commit', '-q', '-am', 'ui');
    await shoot();
    assert.equal(launches, 2);
    const head = git(repo, 'rev-parse', 'HEAD');
    const [one, two] = chapters();
    assert.notEqual(one.shots?.[0].at, head);
    assert.equal(two.shots?.[0].at, head);
  });

  it('re-shoots when the old sha is gone', async () => {
    plan([
      {
        key: 'one',
        shots: [
          {
            id: 's1',
            file: 'one-s1.png',
            caption: 'c',
            source: 'mocks',
            width: 1,
            height: 1,
            at: 'f'.repeat(40),
          },
        ],
      },
    ]);
    writeJson(path.join(dir, 'screens.json'), { one: screensFor('one', 1) });
    await shoot();
    assert.equal(launches, 1);
    assert.equal(chapters()[0].shots?.[0].at, git(repo, 'rev-parse', 'HEAD'));
  });

  it('leaves out a page that shows an error, a screen too wide, and a repo with no recipe', async () => {
    plan([{ key: 'one' }]);
    writeJson(path.join(dir, 'screens.json'), { one: screensFor('one', 2) });
    alerts['/one/1'] = 'Something went wrong: could not be loaded';
    width = 1281;
    assert.equal((await shoot()).code, 0);
    assert.match(gaps(), /one\/s1: the page says/);
    assert.match(gaps(), /one\/s2: .*not a PNG of a size/);
    assert.equal(chapters()[0].shots, undefined);
    writeJson(path.join(home, 'config.json'), {});
    launches = 0;
    const none = await shoot();
    assert.equal(none.code, 0);
    assert.equal(launches, 0);
    assert.match(none.stderr, /no screens recipe/);
  });

  it('shoots a page that only mentions error, and refuses an error status', async () => {
    plan([{ key: 'one' }]);
    writeJson(path.join(dir, 'screens.json'), { one: screensFor('one', 2) });
    statuses['/one/2'] = 500;
    assert.equal((await shoot()).code, 0);
    assert.deepEqual(
      chapters()[0].shots?.map((shot) => shot.id),
      ['s1'],
    );
    assert.match(gaps(), /one\/s2: the page answered 500/);
  });

  it('says so and shoots nothing when the recipe has no ready URL', async () => {
    writeJson(path.join(home, 'config.json'), {
      repos: { 'acme/widgets': { screens: { start: 'true' } } },
    });
    plan([{ key: 'one' }]);
    writeJson(path.join(dir, 'screens.json'), { one: screensFor('one', 1) });
    const result = await shoot();
    assert.equal(result.code, 0);
    assert.equal(launches, 0);
    assert.match(gaps(), /no `ready` URL/);
  });

  it('prepares a batch engine once, in the lock, before the first shot, with every screen read against ready', async () => {
    const calls: string[] = [];
    let prepared: { key: string; name: string; url: string }[] = [];
    setShootDeps({
      withLock: async (_name, _lane, work) => {
        calls.push('lock');
        return work();
      },
      launch: async (_recipe, _repo, options) => {
        calls.push(`launch:${path.basename(options?.logFile ?? '')}`);
        return {
          close: async () => undefined,
          prepare: async (requests) => {
            calls.push('prepare');
            prepared = requests;
          },
          shoot: async () => {
            calls.push('shoot');
            const file = path.join(tmp('shoot-png'), 'x.png');
            writeFileSync(file, pngBytes(1280, 50));
            return { file, status: 200, alerts: '' };
          },
        };
      },
    });
    plan([{ key: 'The loader' }]);
    writeJson(path.join(dir, 'screens.json'), { 'The loader': screensFor('one', 2) });
    assert.equal((await shoot()).code, 0);
    assert.deepEqual(calls, ['lock', 'launch:screens-engine.log', 'prepare', 'shoot', 'shoot']);
    assert.deepEqual(prepared, [
      { ...prepared[0], key: 'The loader/s1', name: 'the-loader-s1', url: 'http://x.test/one/1' },
      { ...prepared[1], key: 'The loader/s2', name: 'the-loader-s2', url: 'http://x.test/one/2' },
    ]);
  });

  it('makes a prepare that throws a could-not-start gap for every screen, and closes the shooter', async () => {
    let closed = 0;
    setShootDeps({
      withLock: original.withLock,
      launch: async () => ({
        close: async () => void (closed += 1),
        prepare: async () => assert.fail('the command would not run'),
        shoot: async () => assert.fail('no shot after a failed prepare'),
      }),
    });
    plan([{ key: 'one' }]);
    writeJson(path.join(dir, 'screens.json'), { one: screensFor('one', 2) });
    assert.equal((await shoot()).code, 0);
    assert.match(
      gaps(),
      /one\/s1: could not start the app or browser \(the command would not run\)/,
    );
    assert.match(gaps(), /one\/s2: could not start/);
    assert.equal(closed, 1);
  });

  it('keeps the story at 12 shots when a stale chapter fails to re-shoot', async () => {
    const old = (key: string, count: number) =>
      Array.from({ length: count }, (_, i) => ({
        id: `s${i + 1}`,
        file: `${key}-s${i + 1}.png`,
        caption: 'c',
        source: 'mocks',
        width: 1,
        height: 1,
        at: 'f'.repeat(40),
      }));
    plan([
      { key: 'a', shots: old('a', 3) },
      { key: 'b', shots: old('b', 3) },
      { key: 'c', shots: old('c', 3) },
      { key: 'd', shots: old('d', 3) },
      { key: 'e' },
    ]);
    // only a is stale (the others' old sha is "gone" too, so give them the head)
    const head = git(repo, 'rev-parse', 'HEAD');
    const file = path.join(dir, 'chapters.json');
    const data = JSON.parse(readFileSync(file, 'utf8'));
    for (const chapter of data.chapters.slice(1, 4)) {
      chapter.shots.forEach((shot: { at: string }) => (shot.at = head));
    }
    writeJson(file, data);
    writeJson(path.join(dir, 'screens.json'), {
      a: screensFor('a', 1),
      b: screensFor('b', 3),
      c: screensFor('c', 3),
      d: screensFor('d', 3),
      e: screensFor('e', 2),
    });
    alerts['/a/1'] = 'Error: could not be loaded';
    assert.equal((await shoot()).code, 0);
    const total = chapters().reduce((sum, chapter) => sum + (chapter.shots?.length ?? 0), 0);
    assert.ok(total <= 12, `story holds ${total} shots`);
    assert.equal(chapters()[0].shots?.length, 3, 'a keeps its old shots');
    assert.match(gaps(), /e\/s1: a story holds at most 12/);
  });
});
