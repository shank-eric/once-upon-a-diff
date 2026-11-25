import { type IncomingMessage } from 'node:http';
import { StoryStore } from '@once-upon-a-diff/stories/store';
import { readMeta } from '@once-upon-a-diff/stories/meta';
import { HttpError, decodeId } from './request.ts';
import { assetFor } from './assets.ts';
import { pageHeaders, localPage, boardPage } from './pages.ts';
import type { Send } from './types.ts';

const HTML = 'text/html; charset=utf-8';

/** The pages and assets of the stories it serves from. */
export function pageServer(stories: StoryStore) {
  /** The pages and assets, which need no token. Returns true when it answered. */
  function servePage(req: IncomingMessage, pathname: string, send: Send): boolean {
    if (req.method !== 'GET') {
      return false;
    }
    const asset = assetFor(pathname);
    if (asset) {
      send(200, asset[0], asset[1]);
      return true;
    }
    const localPath = /^\/local\/([^/]+)\/?$/.exec(pathname);
    if (localPath) {
      const id = decodeId(localPath[1]);
      const dir = stories.dirOf(id);
      if (!dir || readMeta(dir).kind !== 'local') {
        throw new HttpError(404, 'no local story with that id');
      }
      send(200, localPage(id, readMeta(dir)), HTML, pageHeaders());
      return true;
    }
    if (/^\/board\/?$/.test(pathname)) {
      send(200, boardPage(), HTML, pageHeaders());
      return true;
    }
    return false;
  }

  return servePage;
}
