/*
 * What a published rebuild or update must tell: every file of the diff placed, every hunk covered.
 */
import { chaptersOf } from './chapters.ts';
import { keptChapters } from './validate.ts';
import { uncoveredHunks } from './hunk-coverage.ts';
import type { DiffFile } from '@once-upon-a-diff/contracts/types';
import type { Plan } from './chapters.ts';

/** What a rebuild or an update is checked against: the diff the story tells now, and whether uncovered hunks are allowed. */
export interface PublishCheck {
  diff: Map<string, DiffFile>;
  allowUncovered?: boolean;
}

/** Placement and hunk coverage over the whole story: problem lines. */
export function coverageProblems(
  before: Plan,
  after: Plan,
  { diff, allowUncovered = false }: PublishCheck,
): string[] {
  const rels = [...diff.keys()];
  const chapters = chaptersOf(after);
  const problems: string[] = [];
  const placed = new Set<string>();
  chapters.forEach((chapter, i) => {
    for (const entry of chapter.files) {
      if (diff.has(entry.rel)) {
        placed.add(entry.rel);
      } else {
        problems.push(`chapter ${i + 1} names ${entry.rel}, which is not in the diff`);
      }
    }
  });
  const missing = rels.filter((rel) => !placed.has(rel));
  if (missing.length) {
    problems.push(`${missing.length} files are in no chapter: ${missing.join(', ')}`);
  }
  // a ref counts when its chapter's text links it, but a chapter kept as it was published counts all its refs
  const kept = keptChapters(after, before, diff);
  const uncovered = allowUncovered ? [] : uncoveredHunks(chapters, diff, { linked: true, kept });
  if (uncovered.length) {
    const refs = uncovered.flatMap((file) => file.hunks.map((hunk) => hunk.ref));
    problems.push(
      `hunks not covered: ${refs.join(', ')} (a ref counts when the chapter's text links it; --allow-uncovered publishes anyway)`,
    );
  }
  return problems;
}
