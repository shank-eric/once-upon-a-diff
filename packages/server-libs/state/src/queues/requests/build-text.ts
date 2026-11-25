import { plural, shortSha } from '@once-upon-a-diff/terms/text';
import { type Build } from '@once-upon-a-diff/contracts/files/schemas';
import { isRebuild } from '@once-upon-a-diff/stories/rebuild';

/** What a rebuild is of, in words: owner/repo#N, or the local story and its range. */
const subjectOf = (build: Build) =>
  build.number
    ? `${build.repo}#${build.number}`
    : `the local story ${build.story}${build.local ? ` (${build.local.repo_path}, ${build.local.base}..${build.local.head})` : ''}`;

/** A rebuild request in a line: what to keep, what to re-tell, and the reviewer's note on what should change. */
function rebuildText(build: Build): string {
  const from = Number(build.from_step) || 1;
  const where = build.story_dir ? ` The published story: ${build.story_dir}/chapters.json.` : '';
  const why = build.guidance ? ` What should change: "${build.guidance}"` : '';
  const what =
    from > 1
      ? `Rebuild the story for ${subjectOf(build)} from chapter ${from}: keep chapters 1-${from - 1} exactly as published, re-tell chapter ${from} and the rest, and place every file and hunk they don't already tell.`
      : `Rebuild the story for ${subjectOf(build)} from scratch on its current diff, keeping its id.`;
  return `${what}${where}${why}`;
}

/**
 * What a request asks for, in a line for the inbox and `wait`. An update is an addendum by default: one new
 * "Since you read it" chapter for since_sha..the PR's head, first, with the other chapters kept. retell asks for a
 * whole new story (a rebase, or a big rework).
 */
export function buildText(build: Build, reader = "the reviewer's"): string {
  const pr = build.number ? `${build.repo}#${build.number}` : subjectOf(build);
  if (isRebuild(build)) {
    return rebuildText(build);
  }
  if (build.kind === 'local' && build.mode === 'update') {
    const why = build.since_source === 'read' ? `, where ${reader} reading stopped` : '';
    return `Update the story for ${pr} (told over ${shortSha(build.base_sha)}): put a "Since you read it" chapter first for what changed since ${shortSha(build.since_sha || build.base_sha)}${why} (\`once-upon since --story ${build.story}\` lists it), keep the other chapters${build.story_dir ? ` (${build.story_dir}/chapters.json)` : ''}, then \`once-upon local --chapters\``;
  }
  if (build.mode !== 'update') {
    return `Build a story for ${pr}: ${build.url}`;
  }
  if (build.retell) {
    return `Re-tell the story for ${pr} from scratch at the PR's latest commit (it was told from ${shortSha(build.base_sha)}): ${build.url}`;
  }
  const since = build.since_sha || build.base_sha;
  const why = build.since_source === 'read' ? `, where ${reader} reading stopped` : '';
  return `Update the story for ${pr} (told from ${shortSha(build.base_sha)}): put a "Since you read it" chapter first for ${shortSha(since)}..the PR's head${why}, and keep the other chapters: ${build.url}`;
}
/** One line on an update: an addendum from where, or a re-tell. */
export function updateOf(build: Partial<Build>, reader = "the reviewer's"): string {
  if (isRebuild(build)) {
    const from = Number(build.from_step) || 1;
    return (
      (from > 1 ? `rebuild from chapter ${from} (1-${from - 1} kept)` : 'rebuild from scratch') +
      (build.guidance ? `: "${build.guidance}"` : '')
    );
  }
  if (build.mode !== 'update') {
    return '';
  }
  if (build.retell) {
    return `re-tell from scratch (the story was told from ${shortSha(build.base_sha)})`;
  }
  const reads = build.reads || [];
  const since = build.since_sha || build.base_sha;
  return (
    `update: "Since you read it" from ${shortSha(since)}` +
    (build.since_source === 'read'
      ? ` (where ${reader} reading stopped; ${plural(reads.length, 'chapter')} read)`
      : " (the story's old head; no chapters read)")
  );
}
