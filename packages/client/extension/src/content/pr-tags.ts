import { prKey } from '@once-upon-a-diff/terms/ids';
import { ROUTES } from '@once-upon-a-diff/contracts/routes';
import { bridge, extensionAlive, usage } from './bridge.ts';
import type { Listening } from '@once-upon-a-diff/contracts/types';
import type { PrRef, StoryStatus } from './tag-model.ts';
import { listenNotice } from './components/listen-notice.ts';
import { answersBadge, tagFor, requestFor, missingListeners } from './tag-model.ts';
import { createTagHost, showTag, clickedTagButton } from './components/tag-host.ts';
import { createTagPoll, pollTargets } from './tag-poll.ts';
import { createStatusBook } from './status-book.ts';

const LISTENER_LOOKS_MS = [5000, 10000, 15000]; // after Start listening typed its line: asks who listens at about 5, 15 and 30 s

/** The PR title on the classic and the React PR pages (Conversation and Files changed). */
export function titleElement(): Element | null {
  return document.querySelector(
    '.gh-header-title .js-issue-title, h1.gh-header-title, [data-component="PH_Title"] h1, [data-testid="issue-title"], main h1 bdi, main h1',
  );
}

type StatusBody = Pick<StoryStatus, 'state' | 'request'>;

/** The tag's status once a build request went through: Update marks the story updating, else a fresh request. */
function requestedStatus(
  previous: StoryStatus,
  act: string | undefined,
  body: StatusBody,
): StoryStatus {
  return act === 'update'
    ? { ...previous, updating: true, update_state: body.state, request: body.request }
    : { state: body.state, request: body.request };
}

/** Asks the bridge to build, update or re-tell the PR's story for the clicked button: what the tag did and the answer, or null if it was refused. */
async function requestBuild(
  button: HTMLButtonElement,
  pr: PrRef,
  current: StoryStatus | null,
): Promise<{ act: string | undefined; body: StatusBody } | null> {
  const tag = tagFor(current, pr);
  const retell = button.getAttribute('data-act') === 'retell';
  const answer = await bridge.call(ROUTES.buildRequest, {
    body: requestFor(tag, pr, { retell }),
  });
  if (!answer.ok) {
    button.disabled = false;
    return null;
  }
  return { act: tag.act, body: answer.body };
}

/** One page's tags: their hosts, their drawing and their clicks (Build story, Update, Re-tell, and the Story link). */
function createTagUi({
  attr,
  onStory,
  resultOf,
  keep,
  reschedule,
}: {
  attr: string;
  onStory?: (pr: PrRef) => void;
  resultOf: (pr: PrRef) => StoryStatus | null;
  keep: (pr: PrRef, status: StoryStatus) => void;
  reschedule: () => void;
}) {
  async function onClick(event: Event, pr: PrRef, host: Element) {
    usage.count('ext.prTag.click');
    const button = clickedTagButton(event);
    if (!button) {
      if (clickedLink(event) && onStory) {
        event.preventDefault();
        onStory(pr);
      }
      return; // otherwise the Story link is a plain link
    }
    event.preventDefault();
    event.stopPropagation();
    button.disabled = true;
    const built = await requestBuild(button, pr, resultOf(pr));
    if (built) {
      keep(pr, requestedStatus(resultOf(pr) || {}, built.act, built.body));
      reschedule();
    }
    show(host, pr);
  }

  /** A new tag host for this PR, for the page to put where its tag goes. */
  function hostFor(pr: PrRef) {
    const host: HTMLSpanElement = createTagHost(attr, prKey(pr.repo, pr.number), (event) =>
      onClick(event, pr, host),
    );
    return host;
  }

  /** Draws this PR's tag in its host, once there's an answer for it. */
  function show(host: Element, pr: PrRef) {
    const result = resultOf(pr);
    if (result) {
      showTag(host, tagFor(result, pr), answersBadge(result, pr));
    }
  }

  return { hostFor, show };
}

/** The listeners of the repos on the page, among every repo the bridge answered for. */
function listeningOn(listening: Record<string, Listening>, repos: string[]) {
  const onPage = new Set(repos.map((repo) => repo.toLowerCase()));
  return Object.fromEntries(
    Object.entries(listening).filter(([repo]) => onPage.has(repo.toLowerCase())),
  );
}

/** The link under a click, if it landed on one. */
function clickedLink(event: Event) {
  const target = event.composedPath()[0] as Element;
  return target.closest && target.closest('a');
}

/** The listener needs a few seconds to load the skill and start its wait, so the page asks who listens at about 5, 15 and 30 s. */
function listenNoticeWithRelooks(page: {
  known: () => Array<StoryStatus & PrRef>;
  look: (prs: PrRef[]) => Promise<{ ok: boolean }>;
  repos: () => string[];
  showNotice: (repos: string[]) => void;
  stillMissing: () => boolean;
}) {
  let relook: ReturnType<typeof setTimeout> | undefined;
  const notice = listenNotice({
    onStarted: () => {
      clearTimeout(relook);
      const again = (step: number) => {
        relook = setTimeout(async () => {
          if ((await page.look(page.known())).ok) {
            page.showNotice(page.repos());
          }
          if (step + 1 < LISTENER_LOOKS_MS.length && page.stillMissing()) {
            again(step + 1);
          }
        }, LISTENER_LOOKS_MS[step]);
      };
      again(0);
    },
  });
  return { ...notice, cancelRelooks: () => clearTimeout(relook) };
}

/** `scope` limits the poll to the PR on screen, so a PR the page has navigated away from is never looked at again. */
export function createPrTags({
  attr,
  onStory,
  onDue,
  scope,
}: {
  attr: string;
  onStory?: (pr: PrRef) => void;
  onDue?: (prs: PrRef[], signal: AbortSignal) => void | Promise<void>;
  scope?: () => PrRef[];
}) {
  const book = createStatusBook({ onLooked: () => poll.reschedule() }); // the poll's wait starts from each look
  const { look, resultOf } = book;
  let noticeRepos: string[] = [];
  const notice = listenNoticeWithRelooks({
    known: book.known,
    look: (prs) => look(prs, { force: true }),
    repos: () => noticeRepos,
    showNotice: (repos) => showNotice(repos),
    stillMissing: () => stillMissing(),
  });

  // the tags' poll: look() and a click start its wait again, so it is 10 s from the last look
  const poll = createTagPoll({
    failed: book.failed,
    waiting: () => pollTargets(book.results, book.failed(), scope ? scope() : null), // the page's own PR when it says which
    alive: extensionAlive,
    onDue: (prs, signal) => onDue?.(prs, signal),
  });
  poll.start();

  const { hostFor, show } = createTagUi({
    attr,
    onStory,
    resultOf,
    keep: book.keep,
    reschedule: () => poll.reschedule(),
  });

  /** Whether a repo on the page still has no listener. */
  function stillMissing() {
    return missingListeners(listeningOn(book.listening(), noticeRepos)).length > 0;
  }

  /** The notice for the repos on the page that no session is listening for. */
  function showNotice(repos: string[]) {
    noticeRepos = repos;
    notice.set(missingListeners(listeningOn(book.listening(), repos)));
  }

  function clear() {
    notice.cancelRelooks();
    book.reset();
    poll.reschedule();
    notice.remove();
  }

  return {
    look,
    resultOf,
    hostFor,
    show,
    showNotice,
    hideNotice: notice.remove,
    forget: book.forget,
    clear,
  };
}
