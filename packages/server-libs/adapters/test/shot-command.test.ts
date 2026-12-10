// The `cypress` shot engine against a fake spec (test-kit's fake-cypress): a real spawned shell command, no browser and no bridge.
// The command runs once in `prepare`; `shoot` answers from the PNGs it left under the shots folder.
import { after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fakeCypressCommand } from '@once-upon-a-diff/test-kit/fake-cypress';
import { pngBytes } from '@once-upon-a-diff/test-kit/png';
import { tmp } from '@once-upon-a-diff/test-kit/files';
import { commandShooter, commandTimeoutMs, findShots, shotInput } from '../src/shot-command.ts';
import type { ShotRequest } from '../src/shot-types.ts';

const request = (name: string): ShotRequest => ({
  key: `one/${name}`,
  name,
  url: `http://x.test/${name}`,
  viewport: { width: 1280, height: 800 },
  fullPage: false,
  maxHeight: 4000,
});
const names = ['one-s1', 'one-s2'];
const requests = names.map(request);

const png = path.join(tmp('shot-command-png'), 'base.png');
writeFileSync(png, pngBytes(1280, 50));
const shooters: { close(): Promise<void> }[] = [];
after(async () => {
  await Promise.all(shooters.map((shooter) => shooter.close()));
});

/** An engine over a fake spec run with `flags`, prepared. */
async function prepared(flags: string, recipe: { timeout?: number; ready?: string } = {}) {
  const dir = tmp('shot-command');
  const logFile = path.join(dir, 'engine.log');
  const shooter = commandShooter(
    { command: fakeCypressCommand(dir, `--png ${png} ${flags}`), ...recipe },
    dir,
    { logFile, timeoutMs: commandTimeoutMs(recipe.timeout) },
  );
  shooters.push(shooter);
  await shooter.prepare?.(requests);
  return { shooter, dir, logFile };
}

describe('the cypress shot engine', () => {
  it('hands back the PNGs the command left under its nested folder, one per screen name', async () => {
    const { shooter } = await prepared('');
    const first = await shooter.shoot(request('one-s1'));
    assert.deepEqual({ status: first.status, alerts: first.alerts }, { status: 200, alerts: '' });
    assert.ok(readFileSync(first.file).equals(readFileSync(png)));
    assert.ok((await shooter.shoot(request('one-s2'))).file.endsWith('one-s2.png'));
  });

  it('gives the command the input file and the folder under both names, and runs it in the repo', async () => {
    const dir = tmp('shot-command-env');
    const envFile = path.join(dir, 'env.json');
    const shooter = commandShooter(
      {
        command: fakeCypressCommand(dir, `--png ${png} --env ${envFile}`),
        ready: 'http://x.test/',
      },
      dir,
      { timeoutMs: 20_000 },
    );
    shooters.push(shooter);
    await shooter.prepare?.(requests);
    const seen = JSON.parse(readFileSync(envFile, 'utf8'));
    assert.equal(seen.CYPRESS_ONCE_UPON_SHOTS_DIR, seen.ONCE_UPON_SHOTS_DIR);
    assert.equal(seen.CYPRESS_ONCE_UPON_SHOTS_INPUT, seen.ONCE_UPON_SHOTS_INPUT);
    assert.equal(seen.CYPRESS_ONCE_UPON_SHOTS_BASE_URL, 'http://x.test/');
    assert.equal(seen.cwd, realpathSync(dir));
    assert.deepEqual(seen.input, shotInput(requests));
    assert.deepEqual(
      seen.input.screens.map((screen: { name: string }) => screen.name),
      names,
    );
  });

  it('reports a missing screen with the exit code and the log tail, and still hands back the others', async () => {
    const { shooter, logFile } = await prepared('--skip one-s2 --exit 1 --print the-spec-failed');
    assert.ok((await shooter.shoot(request('one-s1'))).file.endsWith('one-s1.png'));
    await assert.rejects(shooter.shoot(request('one-s2')), (err: Error) => {
      assert.match(err.message, /the cypress run exited 1 and made no shot for it/);
      assert.ok(err.message.includes(logFile));
      assert.match(err.message, /the-spec-failed/);
      return true;
    });
  });

  it('says exit 127 for a command that is not there', async () => {
    const dir = tmp('shot-command-127');
    const shooter = commandShooter({ command: 'definitely-not-a-command-xyz' }, dir, {
      timeoutMs: 20_000,
    });
    shooters.push(shooter);
    await shooter.prepare?.(requests);
    await assert.rejects(shooter.shoot(request('one-s1')), /exited 127 and made no shot/);
  });

  it('never takes a (failed) screenshot for the shot', async () => {
    const { shooter } = await prepared('--failed one-s1');
    await assert.rejects(shooter.shoot(request('one-s1')), /made no shot/);
    assert.ok((await shooter.shoot(request('one-s2'))).file.endsWith('one-s2.png'));
  });

  it('reads the sidecar the spec wrote beside a shot', async () => {
    const { shooter } = await prepared('--alerts one-s1=Something_broke');
    assert.equal((await shooter.shoot(request('one-s1'))).alerts, 'Something_broke');
    assert.equal((await shooter.shoot(request('one-s2'))).alerts, '');
  });

  it('kills a command that passes its limit and says so', async () => {
    const { shooter } = await prepared('--hang', { timeout: 0.5 });
    await assert.rejects(
      shooter.shoot(request('one-s1')),
      /passed its 0\.5 s limit and made no shot/,
    );
  });

  it('removes its folder on close, twice over', async () => {
    const { shooter } = await prepared('');
    const { file } = await shooter.shoot(request('one-s1'));
    await shooter.close();
    assert.ok(!existsSync(file));
    await shooter.close();
  });

  it('refuses a recipe without a command', () => {
    assert.throws(() => commandShooter({}, tmp('shot-command-none'), { timeoutMs: 1 }), /command/);
  });
});

describe('the engine helpers', () => {
  it('finds PNGs and sidecars by stem at any depth', () => {
    const dir = tmp('shot-command-find');
    const nested = path.join(dir, 'spec', 'deep');
    mkdirSync(nested, { recursive: true });
    writeFileSync(path.join(nested, 'a.png'), 'x');
    writeFileSync(path.join(dir, 'b.png'), 'x');
    writeFileSync(path.join(dir, 'a.json'), '{}');
    writeFileSync(path.join(dir, 'a (attempt 2).png'), 'x');
    assert.deepEqual([...findShots(dir).png.keys()].sort(), ['a', 'a (attempt 2)', 'b']);
    assert.deepEqual([...findShots(dir).json.keys()], ['a']);
  });

  it('limits the command to 900 seconds and defaults to 600', () => {
    assert.equal(commandTimeoutMs(undefined), 600_000);
    assert.equal(commandTimeoutMs(5000), 900_000);
    assert.equal(commandTimeoutMs(30), 30_000);
  });
});
