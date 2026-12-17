import { api, type In } from '../route-kit.ts';
import type { GithubRefreshAnswer } from './types.ts';

export const GITHUB_ROUTES = {
  githubRefresh: api<In<'githubRefresh'>, GithubRefreshAnswer>(
    'POST',
    '/api/github/refresh',
    'token',
  ),
} as const;
