/** A brief's shape: an author's run on a card, a planner (stops at its plan), the fresh build from a plan, a fixer, and the rest. */
export type Shape =
  | 'author'
  | 'plan'
  | 'build'
  | 'fixer'
  | 'critic'
  | 'storyteller'
  | 'helper'
  | 'research'
  | 'writer'
  | 'finisher';

export interface BriefFacts {
  shape: Shape;
  name: string;
  /** the launching session's first 8: the run is found under it, so the brief names it on the handback line */
  sid: string;
  card: string;
  title: string;
  note?: string | null;
  checkout: string;
  worktree: string;
  notes: string;
  branch: string;
  base: string;
  check?: string;
  task?: string;
  /** a critic's findings file */
  out?: string;
  /** a fixer's checked findings file */
  findingsFrom?: string;
  /** a build author's planner notes file */
  fromNotes?: string;
  fanOut?: boolean;
  /** the repo ships by pull request: a storyteller or finisher drafts the PR text */
  prDraft?: boolean;
  /** the repo's deploy runs the full gate (config.json `repos.<repo>.deploy_gate`): an author or fixer brief carries the GATE line */
  deployGate?: boolean;
  /** the work is visual (`namesUiWork` or `dispatch --look`): an author or fixer brief carries the LOOK line */
  look?: boolean;
  /** a story's folder, and a writer's chapter key, the story id and the keys a finisher writes itself */
  dir?: string;
  key?: string;
  story?: string;
  failed?: string;
  /** the role's agent-type body, for a general-purpose launch (a lean type carries it itself) */
  rules?: string | null;
  /** text appended last (<home>/editor/brief-extra.md, a --general launch only) */
  extra?: string | null;
}

/** What `dispatch` launches each shape as: the lean type, the model and the effort. */
export const LAUNCH: Record<Shape, { type: string; model: string; effort: string }> = {
  author: { type: 'once-upon-author', model: 'sonnet', effort: 'high' },
  plan: { type: 'once-upon-author', model: 'sonnet', effort: 'high' },
  build: { type: 'once-upon-author', model: 'sonnet', effort: 'high' },
  fixer: { type: 'once-upon-author', model: 'sonnet', effort: 'high' },
  critic: { type: 'once-upon-critic', model: 'opus', effort: 'high' },
  storyteller: { type: 'once-upon-storyteller', model: 'sonnet', effort: 'high' },
  helper: { type: 'once-upon-helper', model: 'sonnet', effort: 'medium' },
  research: { type: 'once-upon-helper', model: 'sonnet', effort: 'medium' },
  writer: { type: 'once-upon-helper', model: 'sonnet', effort: 'medium' },
  finisher: { type: 'once-upon-storyteller', model: 'sonnet', effort: 'high' },
};

/** The steps an agent of each shape posts beats for (its M is their count). */
export const STEPS: Record<Shape, string[]> = {
  author: ['read', 'plan', 'code', 'tests', 'green', 'done'],
  plan: ['read', 'plan'],
  build: ['read', 'code', 'tests', 'green', 'done'],
  fixer: ['read', 'fix', 'tests', 'green', 'done'],
  critic: ['read', 'review', 'done'],
  storyteller: ['read', 'plan', 'write', 'publish', 'done'],
  helper: ['read', 'work', 'done'],
  research: ['read', 'research', 'write', 'done'],
  writer: ['read', 'write', 'done'],
  finisher: ['read', 'write', 'publish', 'done'],
};

export const ROLE_WORD: Record<Shape, string> = {
  author: 'an author',
  plan: 'an author (plan only)',
  build: 'an author',
  fixer: 'a fixer',
  critic: 'a critic',
  storyteller: 'a storyteller',
  helper: 'a helper',
  research: 'a researcher',
  writer: 'a chapter writer',
  finisher: 'a story finisher',
};

/**
 * Words in a card's title, task or note that mark a visual change; `dispatch --look` forces the step for a card with none.
 * Not `board`, `page`, `panel`, `column`, `header` or `layout`: in this repo they name server things (the agent board, `once-upon page`, HTTP headers, package layout).
 */
const UI_WORDS =
  /\b(ui|ux|css|scss|html|screen|screenshots?|banner|panes?|modal|dialog|button|chip|badge|toast|tooltip|icon|font|spacing|margin|padding|hover|scroll(?:bar|ing)?|drag(?:ging)?|theme|sidebar|footer|colors?|styles?|styling|render(?:s|ed|ing)?|visual|pixels?|clipp(?:ed|ing)|overlap(?:s|ping)?|dark mode|components?)\b|\.(?:tsx|css|scss)\b|\bpackages\/client(?:-libs)?\//i;

export const namesUiWork = (...texts: Array<string | null | undefined>): boolean =>
  texts.some((text) => !!text && UI_WORDS.test(text));
