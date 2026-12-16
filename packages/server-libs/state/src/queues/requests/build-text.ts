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

const readingStopped = (build: Partial<Build>, reader: string) =>
  build.since_source === 'read' ? `, where ${reader} reading stopped` : '';

const sinceOf = (build: Partial<Build>) => build.since_sha || build.base_sha;

/** A local story's update request in a line. */
function localUpdateText(build: Build, pr: string, reader: string): string {
  const base = shortSha(build.base_sha);
  const since = shortSha(sinceOf(build));
  const kept = build.story_dir ? ` (${build.story_dir}/chapters.json)` : '';
  const chapter = `put a "Since you read it" chapter first for what changed since ${since}${readingStopped(build, reader)}`;
  const lists = `(\`once-upon since --story ${build.story}\` lists it)`;
  return `Update the story for ${pr} (told over ${base}): ${chapter} ${lists}, keep the other chapters${kept}, then \`once-upon local --chapters\``;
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
    return localUpdateText(build, pr, reader);
  }
  if (build.mode !== 'update') {
    return `Build a story for ${pr}: ${build.url}`;
  }
  if (build.retell) {
    return `Re-tell the story for ${pr} from scratch at the PR's latest commit (it was told from ${shortSha(build.base_sha)}): ${build.url}`;
  }
  return `Update the story for ${pr} (told from ${shortSha(build.base_sha)}): put a "Since you read it" chapter first for ${shortSha(sinceOf(build))}..the PR's head${readingStopped(build, reader)}, and keep the other chapters: ${build.url}`;
}

/** One line on a rebuild: from which chapter, and the reviewer's note. */
function rebuildLine(build: Partial<Build>): string {
  const from = Number(build.from_step) || 1;
  const kept =
    from > 1 ? `rebuild from chapter ${from} (1-${from - 1} kept)` : 'rebuild from scratch';
  return kept + (build.guidance ? `: "${build.guidance}"` : '');
}

/** One line on an update: an addendum from where, or a re-tell. */
export function updateOf(build: Partial<Build>, reader = "the reviewer's"): string {
  if (isRebuild(build)) {
    return rebuildLine(build);
  }
  if (build.mode !== 'update') {
    return '';
  }
  if (build.retell) {
    return `re-tell from scratch (the story was told from ${shortSha(build.base_sha)})`;
  }
  const reads = build.reads || [];
  const sinceRead = build.since_source === 'read';
  const where = sinceRead
    ? ` (where ${reader} reading stopped; ${plural(reads.length, 'chapter')} read)`
    : " (the story's old head; no chapters read)";
  return `update: "Since you read it" from ${shortSha(sinceOf(build))}${where}`;
}
