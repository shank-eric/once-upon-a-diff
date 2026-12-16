import { filesChanged } from '@once-upon-a-diff/adapters/git';
import type { PlanChapter } from './chapters.ts';
import { shotOf, SHOT_LIMITS } from './story-shots.ts';

/** One screen asked for in screens.json. */
export interface Screen {
  id: string;
  caption?: string;
  url: string;
  refs?: string[];
  full?: boolean;
}

export interface Todo {
  chapter: PlanChapter;
  key: string;
  screens: Screen[];
}

const isStale = (chapter: PlanChapter, head: string, repo: string): boolean => {
  const shots = (chapter.shots ?? []).map(shotOf);
  if (!shots.length || shots.some((shot) => !shot?.at)) {
    return true;
  }
  const files = (chapter.files ?? []).map((file) => (typeof file === 'string' ? file : file.rel));
  return shots.some(
    (shot) => shot && shot.at !== head && filesChanged(repo, shot.at as string, head, files),
  );
};

export interface ShootPlan {
  todo: Todo[];
  gaps: string[];
  said: string[];
}

/** The first `room` screens of `asked`; the rest go in `gaps` saying `why`. */
export function fitting({
  key,
  asked,
  room,
  why,
  gaps,
}: {
  key: string;
  asked: Screen[];
  room: number;
  why: string;
  gaps: string[];
}): Screen[] {
  asked.slice(Math.max(room, 0)).forEach((screen) => gaps.push(`${key}/${screen.id}: ${why}`));
  return asked.slice(0, Math.max(room, 0));
}

/** Which chapters to shoot and which screens fit the limits; what is left out is a gap line. */
export function planShoots(
  chapters: PlanChapter[],
  screens: Record<string, Screen[]>,
  head: string,
  repo: string,
): ShootPlan {
  const plan: ShootPlan = { todo: [], gaps: [], said: [] };
  for (const chapter of chapters) {
    const key = String(chapter.key ?? '');
    const asked = Array.isArray(screens[key]) ? screens[key] : [];
    if (!asked.length) {
      continue;
    }
    if (!isStale(chapter, head, repo)) {
      plan.said.push(`chapter ${key}: unchanged UI, not re-shot`);
      continue;
    }
    const why = `a chapter holds at most ${SHOT_LIMITS.perChapter} shots`;
    const kept = fitting({ key, asked, room: SHOT_LIMITS.perChapter, why, gaps: plan.gaps });
    plan.todo.push({ chapter, key, screens: kept });
  }
  return plan;
}
