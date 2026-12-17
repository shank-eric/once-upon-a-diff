// Only the names in terms/usage-actions.ts are kept.
import { ROUTES } from '@once-upon-a-diff/contracts/routes';
import { parseBody } from '../validate.ts';
import type { ApiRoute, Call, StoryRoute } from '../types.ts';

function count({ app, body, send, surface }: Call) {
  const { counts } = parseBody('usage', body);
  const counting = app.usage.counting();
  if (counting) {
    app.usage.actions(counts, surface);
  }
  return send(200, { on: counting });
}

export const usageRoutes: ApiRoute[] = [{ route: ROUTES.usageCount, handle: count }];
export const storyUsageRoutes: StoryRoute[] = [{ route: ROUTES.storyUsageCount, handle: count }];
