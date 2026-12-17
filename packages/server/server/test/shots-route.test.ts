/*
 * GET .../shots/:name, the handler called with a fake send: a local story's screenshot comes back as base64 JSON, and a bad name,
 * a missing file, a link, a file that is not a PNG and a PR story are refused.
 */
import '@once-upon-a-diff/test-kit/tmp-root';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ROUTES } from '@once-upon-a-diff/contracts/routes';
import { localStoryRoutes } from '../src/routes/local-story.ts';
import { HttpError } from '../src/request.ts';
import type { ServedStory } from '@once-upon-a-diff/stories/types';
import type { Call } from '../src/types.ts';

const tmp = (name: string) => mkdtempSync(path.join(os.tmpdir(), `once-upon-${name}-`));

/** The first 24 bytes of a PNG: its signature and the header chunk, which is all the route reads to know it is one. */
function pngBytes(width: number, height: number): Buffer {
  const head = Buffer.alloc(24);
  head.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  head.write('IHDR', 12, 'latin1');
  head.writeUInt32BE(width, 16);
  head.writeUInt32BE(height, 20);
  return head;
}

const handler = localStoryRoutes.find((entry) => entry.route === ROUTES.storyShot)!.handle;

function ask(story: { dir: string; kind?: string; sub?: string }) {
  const sent: { status: number; body: unknown }[] = [];
  const call = {
    send: (status: number, body: unknown) => sent.push({ status, body }),
  } as unknown as Call;
  const served = { dir: story.dir, meta: { kind: story.kind ?? 'local' }, sub: story.sub };
  handler(call, served as unknown as ServedStory);
  return sent;
}

const refusal = (status: number) => (err: unknown) =>
  err instanceof HttpError && err.status === status;

test('the shots route is a GET on the read-only key with a :name part', () => {
  assert.equal(ROUTES.storyShot.method, 'GET');
  assert.equal(ROUTES.storyShot.path, '/api/stories/:id/shots/:name');
  assert.equal(ROUTES.storyShot.keys, 'token+page+view');
});

test("a local story's shot is served as base64 JSON", () => {
  const dir = tmp('shot-route');
  mkdirSync(path.join(dir, 'shots'));
  const bytes = pngBytes(32, 20);
  writeFileSync(path.join(dir, 'shots', 'form.png'), bytes);
  const [only] = ask({ dir, sub: 'form.png' });
  assert.equal(only.status, 200);
  assert.deepEqual(only.body, { mime: 'image/png', data: bytes.toString('base64') });
});

test('a bad name, a missing file, a traversal, a link and a file that is not a PNG are a 404, and nothing is sent', () => {
  const dir = tmp('shot-route');
  mkdirSync(path.join(dir, 'shots'));
  writeFileSync(path.join(dir, 'meta.json'), '{}');
  writeFileSync(path.join(dir, 'shots', 'text.png'), 'not a picture');
  const outside = path.join(tmp('shot-out'), 'out.png');
  writeFileSync(outside, pngBytes(8, 8));
  symlinkSync(outside, path.join(dir, 'shots', 'link.png'));
  for (const sub of [
    'gone.png',
    '../meta.json',
    '..%2fmeta.json',
    'Form.PNG',
    'text.png',
    'link.png',
    undefined,
  ]) {
    assert.throws(() => ask({ dir, sub }), refusal(404), String(sub));
  }
});

test('a PR story has no screenshots: a 400', () => {
  const dir = tmp('shot-route');
  mkdirSync(path.join(dir, 'shots'));
  writeFileSync(path.join(dir, 'shots', 'form.png'), pngBytes(8, 8));
  assert.throws(() => ask({ dir, kind: 'github', sub: 'form.png' }), refusal(400));
});
