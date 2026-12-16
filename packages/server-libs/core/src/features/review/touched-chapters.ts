import type { PlanFile } from '@once-upon-a-diff/stories/chapters';

/** The chapters as freshness reads them: their files, and a "Since you read it" range. */
export type FreshnessChapterFiles = { files?: PlanFile[]; since?: { to: string } };

const fileOf = (file: PlanFile) => (typeof file === 'string' ? file : file.rel);

/** The chapters (1-based) that list one of these files. */
export const touchedBy = (chapters: FreshnessChapterFiles[], files: Set<string>) =>
  chapters
    .map((chapter, i) =>
      (chapter.files || []).some((file) => files.has(fileOf(file))) ? i + 1 : 0,
    )
    .filter(Boolean);
