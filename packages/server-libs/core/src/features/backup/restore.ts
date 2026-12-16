/*
 * `once-upon restore COPY`: puts a backup's files back as a home. It refuses a copy that is not whole (no manifest, a file whose
 * sha256 differs), a live bridge, and a home that has anything in it unless forced; a forced restore moves the old home aside
 * (`<home>.before-restore-<stamp>`, never deleted) and keeps its token. The new home is built beside the old and renamed
 * into place. Paths under the old machine's folders are rewritten when asked (rewrite-paths.ts).
 */
import os from 'node:os';
import path from 'node:path';
import { readFileSync } from 'node:fs';
import { readBridgeFile } from '@once-upon-a-diff/adapters/stores/bridge-file';
import { pidAlive } from '@once-upon-a-diff/adapters/os';
import { entriesIn, sha256Of, writeBytes } from '@once-upon-a-diff/adapters/stores/fs/backup-files';
import {
  copyFile,
  ensureDir,
  moveDir,
  ownerOnly,
  pathExists,
  removeDir,
  restrictFile,
} from '@once-upon-a-diff/adapters/stores/fs/files';
import { tokenFile } from '@once-upon-a-diff/foundation/settings';
import { readManifest, type BackupManifest } from './backup.ts';
import { rewriteText, sortedMaps, type PathMap } from './rewrite-paths.ts';

/** The files whose values are paths on the old machine. */
const PATH_FILES = [
  'checkouts.json',
  'stories.json',
  'config.json',
  'agents.jsonl',
  'backlog.jsonl',
];

export interface RestorePlan {
  manifest: BackupManifest;
  maps: PathMap[];
  /** values that would be rewritten, per file */
  counts: Record<string, number>;
  /** the home has something in it: only a forced restore goes on */
  homeInUse: boolean;
}

export interface RestoreOptions {
  force?: boolean;
  /** rewrite the paths of the old machine (the plan's counts say how many) */
  rewrite?: boolean;
  /** extra OLD=NEW prefixes (a repo folder outside the old user's home) */
  map?: PathMap[];
  now?: Date;
}

/** Only a token or config.json (what `once-upon setup` makes) is no reason to refuse. */
const homeInUse = (home: string): boolean =>
  entriesIn(home).some((entry) => !['token', 'config.json'].includes(entry.name));

function liveBridge(home: string): string | null {
  const bridge = readBridgeFile(home);
  return bridge && pidAlive(bridge.pid)
    ? `the bridge (pid ${bridge.pid}) is running on ${home}`
    : null;
}

/** Reads the copy and checks it against its manifest; returns each file's bytes. Throws when it is not whole. */
function readCopy(copy: string): { manifest: BackupManifest; contents: Map<string, Buffer> } {
  if (copy.endsWith('.partial')) {
    throw new Error(`${copy} is an unfinished backup`);
  }
  const manifest = readManifest(copy);
  if (!manifest) {
    throw new Error(`${copy} has no valid manifest.json: it is not a finished backup`);
  }
  const contents = new Map<string, Buffer>();
  for (const file of manifest.files) {
    if (path.isAbsolute(file.path) || file.path.split(path.sep).includes('..')) {
      throw new Error(`the manifest names a path outside the copy: ${file.path}`);
    }
    let bytes: Buffer;
    try {
      bytes = readFileSync(path.join(copy, file.path));
    } catch {
      throw new Error(`${file.path} is missing from the copy`);
    }
    if (bytes.length !== file.bytes || sha256Of(bytes) !== file.sha256) {
      throw new Error(`${file.path} does not match the manifest (the copy is damaged)`);
    }
    contents.set(file.path, bytes);
  }
  return { manifest, contents };
}

const mapsFor = (manifest: BackupManifest, home: string, extra: PathMap[]): PathMap[] =>
  sortedMaps([
    ...extra,
    { from: manifest.home, to: path.resolve(home) },
    { from: manifest.userHome, to: os.homedir() },
  ]);

const rewritten = (file: string, bytes: Buffer, maps: PathMap[]) =>
  PATH_FILES.includes(file)
    ? rewriteText(bytes.toString('utf8'), file.endsWith('.jsonl'), maps)
    : { text: '', count: 0 };

/** What a restore would do, with nothing written: the checks, and how many path values would change. */
export function planRestore(copy: string, home: string, extra: PathMap[] = []): RestorePlan {
  const { manifest, contents } = readCopy(copy);
  const maps = mapsFor(manifest, home, extra);
  const counts: Record<string, number> = {};
  for (const file of PATH_FILES) {
    const bytes = contents.get(file);
    const { count } = bytes ? rewritten(file, bytes, maps) : { count: 0 };
    if (count) {
      counts[file] = count;
    }
  }
  return { manifest, maps, counts, homeInUse: homeInUse(home) };
}

/** Writes the copy's files, paths rewritten, into a new folder. */
function stage(staging: string, contents: Map<string, Buffer>, maps: PathMap[]): void {
  removeDir(staging);
  ownerOnly(staging);
  for (const [file, bytes] of contents) {
    const target = path.join(staging, file);
    ensureDir(path.dirname(target), 0o700);
    const changed = rewritten(file, bytes, maps);
    writeBytes(target, changed.count ? Buffer.from(changed.text) : bytes);
  }
  if (pathExists(path.join(staging, 'config.json'))) {
    restrictFile(path.join(staging, 'config.json'), 0o600);
  }
}

function refuseLiveBridge(home: string): void {
  const live = liveBridge(home);
  if (live) {
    throw new Error(`${live}: stop it first`);
  }
}

function refuseUsedHome(home: string, force: boolean): void {
  if (homeInUse(home) && !force) {
    throw new Error(
      `${home} is not empty: restore with --force to move it aside and restore over it`,
    );
  }
}

function moveHomeAside(home: string, staging: string, now: Date): string {
  const movedAside = `${home}.before-restore-${now.toISOString().replaceAll(/[-:.]/g, '').slice(0, 15)}`;
  if (!moveDir(home, movedAside)) {
    removeDir(staging);
    throw new Error(`could not move ${home} aside to ${movedAside}`);
  }
  if (pathExists(tokenFile(movedAside))) {
    copyFile(tokenFile(movedAside), tokenFile(staging));
    restrictFile(tokenFile(staging), 0o600);
  }
  return movedAside;
}

/** Restores the copy as `home`. Returns where the old home went, when there was one. */
export function runRestore(
  copy: string,
  home: string,
  { force = false, rewrite = false, map = [], now = new Date() }: RestoreOptions = {},
): { movedAside: string | null; files: number } {
  refuseLiveBridge(home);
  const { manifest, contents } = readCopy(copy);
  refuseUsedHome(home, force);
  const maps = rewrite ? mapsFor(manifest, home, map) : [];
  const staging = `${home}.restoring`;
  stage(staging, contents, maps);
  const movedAside = pathExists(home) ? moveHomeAside(home, staging, now) : null;
  if (!moveDir(staging, home)) {
    const kept = movedAside ? `; the old home is at ${movedAside}` : '';
    throw new Error(`could not move ${staging} to ${home}${kept}`);
  }
  return { movedAside, files: contents.size };
}
