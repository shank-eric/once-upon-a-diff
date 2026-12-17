import { ROUTES } from '@once-upon-a-diff/contracts/routes';
import { newId } from '@once-upon-a-diff/foundation/new-ids';
import { applyMarks, withMarks } from '@once-upon-a-diff/state/queues/requests/conversation';
import { HttpError } from '../request.ts';
import { parseBody } from '../validate.ts';
import type { ServedStory } from '@once-upon-a-diff/stories/types';
import type { App, Call, StoryRoute } from '../types.ts';

/** The story's questions, oldest first, each with its answers and marks. */
export const questionsOf = (app: App, story: Pick<ServedStory, 'id'>) =>
  withMarks(app.home, story.id, app.inbox.questions(story.id));

/** `seen` marks only the answers the panel drew, so one that came in between stays unread. */
function mark({ app, body: raw, send }: Call, story: ServedStory) {
  const { action, seen, auto, ids: asked } = parseBody('questionMarks', raw);
  let ids: string[];
  let cleared: string[] | null = null;
  if (action === 'clear') {
    ids = questionsOf(app, story)
      .filter((question) => !question.dismissed)
      .map((question) => question.id);
    cleared = ids;
  } else if (action === 'read_all') {
    // the ones the panel drew (seen), when it says; every unread one for a caller that doesn't
    const drawn = seen ? new Set(Object.keys(seen)) : null;
    ids = questionsOf(app, story)
      .filter((question) => question.unread && (!drawn || drawn.has(question.id)))
      .map((question) => question.id);
  } else {
    const known = new Set(app.inbox.questions(story.id).map((question) => question.id));
    ids = asked.filter((id) => known.has(id));
  }
  const applied = ({ clear: 'dismiss', read_all: 'read' } as Record<string, string>)[action];
  applyMarks(app.home, story.id, { action: applied || action, ids, seen, auto });
  return send(200, { questions: questionsOf(app, story), ...(cleared ? { cleared } : {}) });
}

/** GET: the story's questions and answers. POST: a new question, to the inbox. POST .../marks: see mark. */
function storyQuestions(call: Call, story: ServedStory) {
  const { app, req, body, send } = call;
  if (story.sub === 'marks' && req.method === 'POST') {
    return mark(call, story);
  }
  if (story.sub) {
    throw new HttpError(404, 'not found', 'no_route');
  }
  if (req.method === 'GET') {
    return send(200, { questions: questionsOf(app, story) });
  }
  const { text, step, chapter, chapter_key, file, url } = parseBody('questionAsk', body);
  if (!text.trim()) {
    throw new HttpError(400, 'text is required');
  }
  const question = app.inbox.append({
    type: 'question',
    id: newId('q'),
    ...story.ref,
    step,
    chapter,
    chapter_key,
    file,
    text: text.trim(),
    url,
  });
  return send(200, question);
}

export const questionRoutes: StoryRoute[] = [
  { route: ROUTES.questionsRead, handle: storyQuestions },
  { route: ROUTES.questionAsk, handle: storyQuestions },
  { route: ROUTES.questionMarks, handle: storyQuestions },
];
