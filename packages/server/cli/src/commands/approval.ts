/*
 * `once-upon approval carry --story ID --to SHA`: carries a story's approval to the tip of its branch after a rebase done
 * outside a fixer run (core/src/features/review/carry-approval.ts, `carryApprovalByHand`). It refuses, changing nothing,
 * when SHA is not the branch tip or the tip is not the approved commits rebased onto a moved base.
 */
import { StoryStore } from '@once-upon-a-diff/stories/store';
import { carryApprovalByHand } from '@once-upon-a-diff/core/features/review/carry-approval';
import { shortSha } from '@once-upon-a-diff/terms/text';
import { out } from '../output.ts';
import type { Config } from '@once-upon-a-diff/foundation/settings';
import type { CliOpts, Command } from '../types.ts';

const USAGE = 'usage: once-upon approval carry --story ID --to SHA';

function approval(home: string, _cfg: Config, opts: CliOpts) {
  const [verb] = opts._ || [];
  const id = typeof opts.story === 'string' ? opts.story : undefined;
  const target = typeof opts.to === 'string' ? opts.to : undefined;
  if (verb !== 'carry' || !id || !target) {
    throw new Error(USAGE);
  }
  const done = carryApprovalByHand(new StoryStore({ home }), id, target);
  return out(
    `${id} approval carried ${shortSha(done.from)} -> ${shortSha(done.to)} (manual, commits matched by ${done.byPatch ? 'patch' : 'subject only'})`,
  );
}

export const approvalCommands: Command[] = [
  {
    name: 'approval',
    subs: ['carry'],
    usage: [
      '  once-upon approval carry --story ID --to SHA                                    carry an approval to the branch tip after a rebase done by hand (same subjects one for one, base moved; SHA must be the tip)',
    ],
    run: approval,
  },
];
