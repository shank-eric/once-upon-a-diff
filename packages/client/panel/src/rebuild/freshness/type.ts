/*
 * What the rest of the panel holds of the freshness part (host/context.ts names it). Written out, importing no value, so the
 * context and the part's modules are not an import cycle.
 */
import type { VNode } from '@once-upon-a-diff/ui-kit/parse-markup';
import type { Chapter, Freshness, StoryRequest } from '@once-upon-a-diff/contracts/types';

/** What the "Since you read it" banner says: worked out when the body is drawn, from the chapter and the page's address. */
export interface SinceModel {
  what: string;
  range: string;
  rest: string;
  link: { kind: 'here'; all: string } | { kind: 'url'; url: string; range: string } | null;
}

export interface FreshnessPart {
  readonly current: Freshness | null;
  refresh: () => Promise<void>;
  render: () => void;
  setRequest: (next: StoryRequest | null | undefined) => void;
  view: () => VNode | null;
  sinceModel: (chapter: Chapter | null) => SinceModel | null;
  sinceView: (since: SinceModel | null) => VNode | null;
}
