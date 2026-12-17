/*
 * The inbox from the terminal: read it (inbox), wait for the next question or
 * build request (wait, the listener a Claude session runs as a background
 * task), and answer a question (answer).
 *
 * `wait` itself is core's listening service (core/src/features/listeners/wait/index.ts): it returns what it took or why it stopped,
 * and this prints it, line for line what the once-upon-listen skill acts on.
 */
import {
  Inbox,
  filterEntries,
  type QuestionWithAnswers as Question,
} from '@once-upon-a-diff/state/queues/requests/inbox';
import {
  clearAsking,
  readHanded,
  readQaMarks,
} from '@once-upon-a-diff/state/queues/requests/conversation';
import {
  Listening,
  stoppedEvent,
  stoppedLines,
} from '@once-upon-a-diff/core/features/listeners/service';
import { StoryStore } from '@once-upon-a-diff/stories/store';
import { answerRefs } from '@once-upon-a-diff/stories/validate';

import { out, describe } from '../output.ts';
import { cwdOf, readText } from '../run-context.ts';
import { given } from '../options.ts';
import { ask, asking } from './inbox-ask.ts';
import { ANSWER_USAGE, ASK_USAGE, ASKING_USAGE, INBOX_USAGE, WAIT_USAGE } from './inbox-usage.ts';
import type { Config } from '@once-upon-a-diff/foundation/settings';
import type { CliOpts, Command } from '../types.ts';

export { storyIdOf } from './inbox-story-id.ts';

function inbox(home: string, cfg: Config, opts: CliOpts) {
  const messages = new Inbox(home);
  const entries = filterEntries(
    opts.unread
      ? messages.unread((opts.consumer as string | undefined) || 'default', { advance: true })
      : messages.all(),
    opts,
  );
  for (const entry of entries) {
    out(opts.json ? JSON.stringify(entry) : describe(entry) + '\n');
  }
}

/** `once-upon wait`: prints the request it was handed (or why it stopped), and exits 2 when --timeout ran out. */
async function wait(home: string, cfg: Config, opts: CliOpts) {
  const flag = (value: CliOpts[string]) => value as string | true | undefined;
  const outcome = await new Listening(home).wait({
    repo: flag(opts.repo),
    story: flag(opts.story),
    type: flag(opts.type),
    consumer: flag(opts.consumer),
    timeout: flag(opts.timeout),
    noAutoStop: !!opts['no-auto-stop'],
    keep: !!opts['keep'],
    noRelay: !!opts['no-relay'],
    // ONCE_UPON_WAIT_POLL (seconds) is for tests: a wait with a short --timeout then ends within it, not a whole 2 s poll later
    pollSeconds: Number(process.env.ONCE_UPON_WAIT_POLL) || undefined,
    cwd: cwdOf(),
  });
  if (outcome.kind === 'timeout') {
    process.exitCode = 2;
    return;
  }
  if (outcome.kind === 'stopped') {
    // a wait that stopped itself: the listener says so and doesn't start it again
    if (opts.json) {
      out(JSON.stringify(stoppedEvent(outcome.scope, outcome.reason)));
      return;
    }
    stoppedLines(outcome.scope, outcome.reason).forEach(out);
    return;
  }
  for (const { entry, relay, lines } of outcome.items) {
    if (opts.json) {
      out(
        JSON.stringify(
          relay ? { ...entry, relay: { agent: relay.agent, message: relay.message } } : entry,
        ),
      );
      continue;
    }
    out(describe(entry));
    lines.forEach(out);
    out('');
  }
}

/** The files of a story (a ref's path must be one of them), or undefined when the story can't be read. */
function storyFilesOf(home: string, id: string): string[] | undefined {
  const data = new StoryStore({ home }).load(id);
  return data ? data.files.map((file) => file.rel) : undefined;
}

function answerText(opts: CliOpts): string {
  const text = opts.file ? readText(opts.file as string) : opts.text;
  if (!opts.question || !text || text === true) {
    throw new Error('usage: once-upon answer --question ID (--text T | --file F) [--refs R]');
  }
  return String(text);
}

/** A question relayed to its story's agent, which is asked again or answered by someone else meanwhile: the late relay doesn't add a second answer. */
function refuseLateRelay(
  home: string,
  question: Question,
  handed: ReturnType<typeof readHanded>[string] | undefined,
  answeredBy: string | undefined,
) {
  if (!handed?.via || answeredBy !== handed.consumer) {
    return;
  }
  if (question.answers.length) {
    throw new Error(`${question.id} is already answered: not adding another`);
  }
  if (readQaMarks(home, question.story).dismissed[question.id]) {
    throw new Error(`${question.id} was dismissed: not answering it`);
  }
}

function answer(home: string, cfg: Config, opts: CliOpts) {
  const messages = new Inbox(home);
  const text = answerText(opts);
  const question = messages.questions().find((entry) => entry.id === opts.question);
  if (!question) {
    throw new Error(`no question ${opts.question}`);
  }
  // the places the text links to, as `[text](ref:<id>)`
  const refs =
    typeof opts.refs === 'string'
      ? answerRefs(
          JSON.parse(readText(opts.refs)) as unknown,
          text,
          storyFilesOf(home, question.story),
        )
      : [];
  // who answered, for the panel: --consumer, else the wait it was handed to
  const handed = readHanded(home)[question.id];
  const answeredBy = given(opts.consumer) ?? handed?.consumer;
  refuseLateRelay(home, question, handed, answeredBy);
  const added = messages.append({
    type: 'answer',
    question: question.id,
    story: question.story,
    text: text.trim(),
    ...(answeredBy ? { by: answeredBy } : {}),
    ...(refs.length ? { refs } : {}),
  });
  clearAsking(home, question.id);
  out(added.id);
}

export const inboxCommands: Command[] = [
  {
    name: 'inbox',
    usage: INBOX_USAGE,
    run: inbox,
  },
  {
    name: 'wait',
    usage: WAIT_USAGE,
    run: wait,
  },
  {
    name: 'ask',
    usage: ASK_USAGE,
    run: ask,
  },
  {
    name: 'asking',
    usage: ASKING_USAGE,
    run: asking,
  },
  {
    name: 'answer',
    usage: ANSWER_USAGE,
    run: answer,
  },
];
