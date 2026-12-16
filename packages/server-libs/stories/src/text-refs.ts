/*
 * Text that looks like a reference, which no longer links anything. A chapter's narrative links to a place by id
 * (`[text](ref:<id>)`, to an entry of the chapter's `refs`), never by a file name or a line in backticks. lintTextRefs warns an author whose
 * narrative still writes `` `path:45` `` or `` `name.ts` `` where a link was meant.
 */
import { parseLineRef } from '@once-upon-a-diff/terms/line-refs';
import type { Chapter } from '@once-upon-a-diff/contracts/types';
import type { Plan, PlanChapter } from './chapters.ts';

/** The file a name is (an exact path), else every file it is a path suffix of. */
export const findIn = (name: string, scope: string[]): string | string[] =>
  scope.find((rel) => rel === name) || scope.filter((rel) => rel.endsWith('/' + name));

/** Whether a backticked word could be a file name: no spaces, and a dot or a slash. */
export const mayBeFile = (name: string) => !!name && !/\s/.test(name) && /[./]/.test(name);

/** The text of a chapter the panel draws as markdown. */
export const textOf = (
  chapter: Pick<Chapter, 'headline' | 'scenario' | 'summary' | 'narrative'>,
): string =>
  [chapter.headline, chapter.scenario, chapter.summary, chapter.narrative]
    .filter(Boolean)
    .join('\n\n');

const namesListedFile = (name: string, listed: string[]) => {
  if (!mayBeFile(name)) {
    return false;
  }
  const found = findIn(name, listed);
  return typeof found === 'string' || found.length > 0;
};

const looksLikeRef = (code: string, listed: string[]) => {
  const { name, line } = parseLineRef(code);
  return namesListedFile(name, listed) || !!(line && (!name || mayBeFile(name)));
};

function textRefsOf(chapter: PlanChapter): string[] {
  const listed = (chapter.files || []).map((entry) =>
    typeof entry === 'string' ? entry : entry.rel,
  );
  const src = textOf({
    headline: chapter.headline || '',
    scenario: chapter.scenario || '',
    summary: chapter.summary || '',
    narrative: chapter.narrative || '',
  })
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/\[[^\]]*\]\(ref:[^)\s]*\)/g, ' '); // a ref link's text is a link already
  const codes = [...src.matchAll(/`([^`\n]+)`/g)].map((match) => match[1]);
  return [...new Set(codes.filter((code) => looksLikeRef(code, listed)))];
}

/**
 * Warnings for the backticks in a plan's chapter text that name one of the chapter's files or point at lines
 * (`path:45`, `:45`) and are not inside a ref link: they draw as plain code. One line per chapter and mention.
 */
export function lintTextRefs(plan: Plan): string[] {
  return (plan.chapters || []).flatMap((chapter, i) =>
    textRefsOf(chapter).map(
      (code) =>
        `chapter ${i + 1}: \`${code}\` is text, not a link: add a ref and write [text](ref:<id>)`,
    ),
  );
}
