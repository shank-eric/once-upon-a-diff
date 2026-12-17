/*
 * The backlog from the terminal: `once-upon backlog add|list|show|dump|edit|start|done|land|hold|unhold|skip-critic|someday|drop|reopen`. It reads and writes the backlog file
 * (state/src/queues/backlog/index.ts) in-process, so nothing goes over HTTP; the board shows the items as its Backlog column.
 */
import type { Config } from '@once-upon-a-diff/foundation/settings';
import type { CliOpts, Command } from '../types.ts';
import { callOf, type Verb } from './backlog-call.ts';
import { add, adopt, branch, claim, done, edit, move, start } from './backlog-card.ts';
import { drop, reopen } from './backlog-drop.ts';
import {
  after,
  hold,
  land,
  research,
  shipCheck,
  skipCritic,
  someday,
  unhold,
} from './backlog-mark.ts';
import { dump, list, show } from './backlog-show.ts';

const USAGE =
  'usage: once-upon backlog add ("TITLE" | --title TEXT | --title-file PATH | --title -) [--note TEXT | --note-file PATH | --note -] [--repo owner/name] [--branch NAME] [--research] [--by NAME]\n' +
  '       once-upon backlog list [--all] [--json] [--someday] [--implicit]\n' +
  '       once-upon backlog dump [--json] [ID...]\n' +
  '       once-upon backlog adopt ID [--title TEXT] [--by NAME]\n' +
  '       once-upon backlog show ID\n' +
  '       once-upon backlog edit ID [--title TEXT] [--note TEXT | --note-file PATH | --note -] [--repo owner/name] [--story ID]\n' +
  '       once-upon backlog start ID [--branch NAME] [--repo owner/name] [--by NAME]\n' +
  '       once-upon backlog branch ID NEW-BRANCH [--by NAME]\n' +
  '       once-upon backlog move ID --before ID | --top | --bottom\n' +
  '       once-upon backlog done ID [--sha SHA] [--outcome TEXT | --outcome-file PATH] [--by NAME]\n' +
  '       once-upon backlog land [PICKED_SHA...] --from REF --to REF [--by NAME] [--dry-run]\n' +
  '       once-upon backlog ship-check SHA... --from REF\n' +
  '       once-upon backlog hold ID [--reason TEXT | --reason-file PATH] [--off]\n' +
  '       once-upon backlog unhold ID\n' +
  '       once-upon backlog skip-critic ID [--off]\n' +
  '       once-upon backlog research ID [--off]\n' +
  '       once-upon backlog after ID OTHER-ID | ID --off\n' +
  '       once-upon backlog someday ID [--off]\n' +
  '       once-upon backlog drop ID [--into CARD]\n' +
  '       once-upon backlog reopen ID';

/** `backlog VERB`: one function per verb. */
const VERBS: Record<string, Verb> = {
  adopt,
  add,
  list,
  show,
  dump,
  edit,
  start,
  branch,
  claim,
  move,
  done,
  land,
  'ship-check': shipCheck,
  hold,
  unhold,
  'skip-critic': skipCritic,
  research,
  after,
  someday,
  drop,
  reopen,
};

function backlog(home: string, _cfg: Config, opts: CliOpts) {
  const [verb = '', ...words] = opts._ || [];
  if (!Object.hasOwn(VERBS, verb)) {
    throw new Error(USAGE);
  }
  return VERBS[verb](callOf(home, opts, words));
}

export const backlogCommands: Command[] = [
  {
    name: 'backlog',
    subs: [
      'add',
      'list',
      'show',
      'dump',
      'edit',
      'start',
      'claim',
      'branch',
      'adopt',
      'move',
      'done',
      'land',
      'ship-check',
      'hold',
      'unhold',
      'skip-critic',
      'research',
      'after',
      'someday',
      'drop',
      'reopen',
    ],
    usage: [
      '  once-upon backlog add "TITLE" [--note TEXT] [--repo owner/name] [--branch NAME]  keep something for later: a card in the board\'s Backlog column',
      '  once-upon backlog edit ID [--title TEXT] [--note TEXT] [--repo owner/name] [--story ID]  change an open card in place (an empty --note, --repo or --story clears it; a long note: --note-file PATH or --note -; --story links its story, for a repair)',
      '  once-upon backlog list [--all] [--json] [--someday] | show ID | drop ID [--into CARD] | reopen ID  the items in board order (open ones, or all), one item, drop one (an implicit card too; a card with an open run needs --into CARD, which moves it first), or bring a dropped one back',
      '  once-upon backlog dump [--json] [ID...]                                          every card as the fold computes it (standing, listed, closed, shipped time), those of agents too; or just those named',
      '  once-upon backlog done ID [--sha SHA] [--outcome TEXT]                           the work landed: the card goes to Done for an hour (--outcome keeps what it came to on the card)',
      '  once-upon backlog land [PICKED_SHA...] --from REF --to REF [--dry-run]           a deploy: mark done the cards whose recorded commit (agent finish --commit) is in the range (a repo with no deploy lands by merged PR: the bridge does it)',
      '  once-upon backlog ship-check SHA... --from REF                                   before a deploy: refuse a commit whose card waits (backlog after) for a base that has not landed and is not an earlier commit of the batch',
      '  once-upon backlog adopt ID [--title TEXT]                                        an implicit card (a run that did not start in the backlog; list --implicit shows them) becomes a backlog card with the same id',
      '  once-upon backlog hold ID [--reason TEXT] [--off] | unhold ID                    put the card on hold: paused, moved to the On hold column, its work still counts; no author starts on it until it is released',
      '  once-upon backlog skip-critic ID [--off]                                         the card needs no critic: built with none passing it is Ready for your review, not Agent checks',
      '  once-upon backlog research ID [--off] | add "TITLE" --research                  a research card (no code): its research run\'s done hand-back lands it, with no critic, story or deploy; the outcome stays on the card (dispatch --role research marks it itself)',
      '  once-upon backlog after ID OTHER-ID | ID --off                                   the card waits for another card: Agent checks or On hold, labeled "waits for <title>", never Waiting; free to review once that card is approved, ships after it lands; clears itself when that card lands or is dropped',
      '  once-upon backlog someday ID [--off]                                             maybe someday: out of the main list into a collapsed Someday section (list --someday shows it)',
      '  once-upon backlog move ID --before ID | --top | --bottom                        reorder: new items go to the bottom',
      "  once-upon backlog start ID [--branch NAME]                                       work began: the card moves onto that branch's work card",
      '  once-upon backlog branch ID NEW-BRANCH                                           the branch was renamed or switched: the card and its open runs move to it, so the board keeps its worktree and story',
      "  once-upon backlog claim ID [--branch NAME]                                       retired: writes nothing (a card's runs say who works it); --branch still starts the card",
    ],
    run: backlog,
  },
];
