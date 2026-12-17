/*
 * What the content script's router tells every page. Types only, so the pages can name it without importing the router.
 */
import type { PageKind } from '@once-upon-a-diff/github-page/pages';

export type RouteReason = 'tick' | 'event' | 'back';

/** What the router tells every page; navigated: the URL changed since the last look. */
export interface PageRoute {
  kind: PageKind;
  navigated: boolean;
  reason: RouteReason;
}
