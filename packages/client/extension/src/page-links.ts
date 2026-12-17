// Only a link of the right shape is opened: http on the bridge's 127.0.0.1 or https on a host name, to /board/ with a page key in the fragment.

export type ExtensionPageKind = 'board';

const KEY = String.raw`#key=page\.[A-Za-z0-9_-]+`;
const LOOPBACK = String.raw`http:\/\/127\.0\.0\.1:\d{2,5}`;
const NAMED = String.raw`https:\/\/[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*`;

/** Whether `url` is a link to the bridge's board page, with its key. */
export function isPageLink(kind: ExtensionPageKind, url: unknown): url is string {
  return (
    typeof url === 'string' && new RegExp(`^(?:${LOOPBACK}|${NAMED})\\/${kind}\\/${KEY}$`).test(url)
  );
}
