/** The prompt that starts a listening session, and how to run the CLI from a shell. */
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { tilde } from '@once-upon-a-diff/foundation/repos';
import { onPath } from '@once-upon-a-diff/adapters/os';

const BIN = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../../../../server/bridge/bin/once-upon.mjs',
);
const shq = (word: string) =>
  /^[A-Za-z0-9_./:=@%+-]+$/.test(word) ? word : `'${String(word).replace(/'/g, "'\\''")}'`;
let cliCache: boolean | null = null;
/** How to run the CLI from a shell: `once-upon` when it's on PATH, else node and the script by full path. */
export function cliCommand(found: boolean = cliCache ?? (cliCache = onPath('once-upon'))): string {
  return found ? 'once-upon' : `${shq(process.execPath)} ${shq(BIN)}`;
}

/**
 * The listen prompt: one line for the once-upon-listen skill (skills/once-upon-listen), naming the repo
 * (or the one story), plus the long form for a session without the skill. A story's wait takes its questions and
 * its Rebuild requests.
 */
export function listenPrompt(
  {
    repo = null,
    story = null,
    checkout = null,
  }: { repo?: string | null; story?: string | null; checkout?: string | null } = {},
  cli = cliCommand(),
) {
  const { arg, waitFor } = waitScope(repo, story);
  const wait = `${cli} wait${waitFor}`;
  const where = whereToRun(checkout, repo);
  const fixes =
    `For a fix request, make one change that addresses its notes, commit it as my repo rules say, never push, and run \`${cli} fixed --request <id> --sha <sha>\`; ` +
    `say which files you're changing first with \`${cli} working --story <story> --files <a,b>\`. `;
  return {
    repo,
    story: repo ? null : story,
    checkout: checkout ? tilde(checkout) : null,
    prompt: `/once-upon-listen${arg}`,
    command: wait,
    details:
      `${where} \`${wait}\` as a background task, and start it again each time it exits. For a question, answer it and run \`${cli} answer --question <id> --text "<answer>"\`. ` +
      `${buildsLine(repo, story, cli)}${fixes}Keep going until I say stop.`,
  };
}

/** Where the session runs the wait: in the checkout named, else in its own checkout of the repo. */
function whereToRun(checkout: string | null, repo: string | null): string {
  if (checkout) {
    return `In ${tilde(checkout)}, run`;
  }
  return repo ? `In your checkout of ${repo}, run` : 'Run';
}

/** What the wait covers: the argument the prompt names, and the flags of the wait command. */
function waitScope(repo: string | null, story: string | null): { arg: string; waitFor: string } {
  if (repo) {
    return { arg: ` ${repo}`, waitFor: ` --repo ${repo}` };
  }
  if (story) {
    return {
      arg: ` --story ${story}`,
      waitFor: ` --story ${story} --type question,build_request,fix_request,approved`,
    };
  }
  return { arg: '', waitFor: '' };
}

/** What a build request asks of the session, for a repo's wait or a story's. */
function buildsLine(repo: string | null, story: string | null, cli: string): string {
  if (repo) {
    return `For a build request, build the story with /once-upon <PR url>; publishing it finishes the request (run \`${cli} done <id> --failed\` if it can't be built). `;
  }
  if (story) {
    return `For a build request (the panel's Rebuild), rebuild the story with /once-upon as its "Rebuilding a story" section says; publishing it finishes the request. `;
  }
  return '';
}

/** The one-story line, for the session that built it. */
export function storyPromptOf(story: string | null) {
  if (!story) {
    return null;
  }
  const { prompt, command, details } = listenPrompt({ story });
  return { prompt, command, details };
}
