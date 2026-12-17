/*
 * The per-file view the local page draws.
 */
import type { DiffFile, LocalFile } from '@once-upon-a-diff/contracts/types';
import { pathSha } from '../diff.ts';

type Viewed = Record<string, { hash?: string }>;
type Shown = Map<string, DiffFile> | null;
const NO_CHANGES = { stats: { added: 0, removed: 0 }, hunks: [] };

/** The file as Hide whitespace draws it (an empty one when the -w diff dropped it); null when the full diff is drawn. */
const withoutWhitespaceOf = (rel: string, file: DiffFile | null | undefined, shown: Shown) =>
  shown && file && !file.binary ? shown.get(rel) || NO_CHANGES : null;

const noStats = { added: 0, removed: 0 };

/** What the file is, the same however it is drawn. */
const identityOf = (file: DiffFile | null | undefined) => ({
  kind: file ? file.kind : ('modified' as const),
  renamed_from: file && file.renamed_from ? file.renamed_from : null,
  binary: !!(file && file.binary),
  hash: file ? file.hash : null,
});

type Drawn = Pick<DiffFile, 'stats' | 'hunks'>;

/** The stats and hunks drawn, and whether Hide whitespace left no hunk of a file that has some. */
const drawnOf = (file: DiffFile | null | undefined, withoutWhitespace: Drawn | null) => {
  const drawn = withoutWhitespace || file;
  return {
    stats: drawn ? drawn.stats : noStats,
    hunks: drawn ? drawn.hunks : [],
    whitespace_only: !!(
      withoutWhitespace &&
      file!.hunks.length && // withoutWhitespace is only made for a file of the diff
      !withoutWhitespace.hunks.length
    ),
  };
};

const viewedOf = (file: DiffFile | null | undefined, mark: { hash?: string } | undefined) => ({
  viewed: !!(mark && file && mark.hash === file.hash),
  viewed_changed: !!(mark && file && mark.hash !== file.hash),
});

function localFileOf(
  rel: string,
  file: DiffFile | null | undefined,
  shown: Shown,
  mark: { hash?: string } | undefined,
): LocalFile {
  const withoutWhitespace = withoutWhitespaceOf(rel, file, shown);
  return {
    rel,
    sha: pathSha(rel),
    ...identityOf(file),
    ...drawnOf(file, withoutWhitespace),
    ...viewedOf(file, mark),
  };
}

/**
 * Each file as the local page draws it. Hide whitespace changes what's drawn (hunks, stats) but not what a file
 * is: the file list and the hash that viewed marks are checked against always come from the full diff, so the
 * toggle never flips them.
 */
export function localFilesOf(
  rels: string[],
  diff: Map<string, DiffFile> | null,
  shown: Map<string, DiffFile> | null,
  viewed: Viewed,
): LocalFile[] {
  return rels.map((rel) => localFileOf(rel, diff && diff.get(rel), shown, viewed[rel]));
}
