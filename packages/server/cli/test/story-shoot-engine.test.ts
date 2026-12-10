// `once-upon story shoot` through runVerb with the real `launchShooter` and a recipe whose engine is `cypress`, its command a fake
// spec (test-kit's fake-cypress, a real spawned shell command): shots are ingested into shots/ and chapters.json with no `start`
// and no `ready`, and a screen the run did not shoot is a line in screens-gaps.md with its exit code and log. No browser, no
// bridge, no runCli: it proves the engine seam end to end through the verb, which story-shoot.test.ts's fake shooter cannot.
import { after, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { launchShooter } from '@once-upon-a-diff/adapters/browser';
import { fakeCypressCommand } from '@once-upon-a-diff/test-kit/fake-cypress';
import { pngBytes } from '@once-upon-a-diff/test-kit/png';
import { setShootDeps } from '@once-upon-a-diff/stories/story-shoot';
import { runVerb, tmp, writeJson } from './helpers.ts';

const git = (repo: string, ...args: string[]) =>
  execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], {
    encoding: 'utf8',
  }).trim();

let home: string;
let repo: string;
let dir: string;
let storyDir: string;
let png: string;
const original = setShootDeps({
  launch: launchShooter,
  withLock: async (_name, _lane, work) => work(),
});
after(() => setShootDeps(original));

/** Points the repo's recipe at a fake spec run with `flags`. */
function recipe(flags: string, extra: Record<string, unknown> = {}) {
  writeJson(path.join(home, 'config.json'), {
    repos: {
      'acme/widgets': {
        screens: {
          engine: 'cypress',
          command: fakeCypressCommand(tmp('shoot-fake'), `--png ${png} ${flags}`),
          source: 'local-stack',
          ...extra,
        },
      },
    },
  });
}
const shoot = () =>
  runVerb(home, ['story', 'shoot', '--dir', dir, '--repo', repo, '--story-dir', storyDir]);
const chapters = () =>
  JSON.parse(readFileSync(path.join(dir, 'chapters.json'), 'utf8')).chapters as {
    shots?: { id: string; file?: string; source: string; width: number; url?: string }[];
  }[];
const gaps = () => readFileSync(path.join(dir, 'screens-gaps.md'), 'utf8');

beforeEach(() => {
  home = tmp('engine-home');
  repo = tmp('engine-repo');
  dir = tmp('engine-dir');
  storyDir = tmp('engine-story');
  png = path.join(tmp('engine-png'), 'base.png');
  writeFileSync(png, pngBytes(1280, 50));
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'remote', 'add', 'origin', 'https://github.com/acme/widgets.git');
  mkdirSync(path.join(repo, 'ui'));
  writeFileSync(path.join(repo, 'ui/a.tsx'), 'a');
  git(repo, 'add', '.');
  git(repo, 'commit', '-q', '-m', 'one');
  writeJson(path.join(dir, 'chapters.json'), {
    chapters: [{ key: 'The loader', title: 't', files: [{ rel: 'ui/a.tsx' }] }],
  });
  writeJson(path.join(dir, 'screens.json'), {
    'The loader': [
      { id: 's1', caption: 'one', url: 'https://app.test/one' },
      { id: 's2', caption: 'two', url: 'https://app.test/two' },
    ],
  });
});

describe('story shoot with the cypress engine', () => {
  it('ingests the PNGs the command left, with no start and no ready URL', async () => {
    recipe('');
    const result = await shoot();
    assert.equal(result.code, 0, result.stderr);
    assert.ok(existsSync(path.join(storyDir, 'shots/the-loader-s1.png')));
    assert.ok(existsSync(path.join(storyDir, 'shots/the-loader-s2.png')));
    assert.deepEqual(
      chapters()[0].shots?.map((shot) => [shot.id, shot.source, shot.width, shot.url]),
      [
        ['s1', 'local-stack', 1280, 'https://app.test/one'],
        ['s2', 'local-stack', 1280, 'https://app.test/two'],
      ],
    );
    assert.equal(gaps(), '');
  });

  it('lists a screen the run did not shoot in screens-gaps.md with the exit code and the log', async () => {
    recipe('--skip the-loader-s2 --exit 1 --print spec-went-wrong');
    const result = await shoot();
    assert.equal(result.code, 0, result.stderr);
    assert.ok(existsSync(path.join(storyDir, 'shots/the-loader-s1.png')), 'the shot it made stays');
    assert.ok(!existsSync(path.join(storyDir, 'shots/the-loader-s2.png')));
    const line = gaps();
    assert.match(line, /The loader\/s2: the cypress run exited 1 and made no shot for it/);
    assert.match(line, /spec-went-wrong/);
    assert.ok(line.includes(path.join(dir, 'screens-engine.log')));
    assert.ok(existsSync(path.join(dir, 'screens-engine.log')));
    assert.ok(!line.includes('The loader/s1'));
  });

  it('refuses a page the spec reported as an error, like the playwright engine does', async () => {
    recipe('--alerts the-loader-s1=Error:_the_page_could_not_be_loaded');
    assert.equal((await shoot()).code, 0);
    assert.match(gaps(), /The loader\/s1: .*(alert|error)/i);
    assert.ok(existsSync(path.join(storyDir, 'shots/the-loader-s2.png')));
  });

  it('reports every screen as not shot when the command cannot run', async () => {
    recipe('', { command: 'definitely-not-a-command-xyz' });
    assert.equal((await shoot()).code, 0);
    assert.match(gaps(), /The loader\/s1: the cypress run exited 127/);
    assert.match(gaps(), /The loader\/s2: the cypress run exited 127/);
  });

  it('refuses a recipe with start but no ready, since nothing says when the app is up', async () => {
    recipe('', { start: 'node app.js' });
    assert.equal((await shoot()).code, 0);
    assert.match(gaps(), /no `ready` URL/);
    assert.ok(!existsSync(path.join(storyDir, 'shots/the-loader-s1.png')));
    assert.ok(!existsSync(path.join(dir, 'screens-engine.log')), 'the command was not run');
  });
});
