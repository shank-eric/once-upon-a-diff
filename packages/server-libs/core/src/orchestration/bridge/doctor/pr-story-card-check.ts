import { prStoriesToCard, PR_STEP_WORDS, type PrLinkStep } from '../pr-story-card-migration.ts';
import type { Check, Finding } from './finding.ts';

const stepCounts = (done: { step: PrLinkStep }[]): string =>
  (Object.keys(PR_STEP_WORDS) as PrLinkStep[])
    .map((step) => [step, done.filter((one) => one.step === step).length] as const)
    .filter(([, count]) => count)
    .map(([step, count]) => `${count} ${step}`)
    .join(', ');

/**
 * A PR story that is not merged records its card (pr-story-card-migration.ts). A plain doctor counts what would be written, by step,
 * and the stories left alone, and names `doctor --pr-story-cards`, which prints each one; `--fix` writes (and journals it:
 * `doctor --undo-pr-story-cards` takes it back).
 */
export const prStoriesCardCheck: Check = ({ home, fix }) => {
  const { done, listed } = prStoriesToCard(home, { write: fix });
  const found: Finding[] = [];
  if (done.length) {
    const steps = stepCounts(done);
    found.push(
      fix
        ? {
            level: 'PASS',
            name: 'PR stories name their card',
            detail: `${done.length} PR stories now record their card (${steps}); undo: once-upon doctor --undo-pr-story-cards`,
          }
        : {
            level: 'INFO',
            name: 'PR stories name their card',
            detail: `${done.length} PR stories would record their card (${steps}); every link, each with its step: once-upon doctor --pr-story-cards`,
            fix: 'Run: once-upon doctor --fix',
          },
    );
  }
  if (listed.length) {
    found.push({
      level: 'INFO',
      name: 'PR stories with no card recorded',
      detail: `${listed.length} PR stories that are not merged, left alone, each with why: once-upon doctor --pr-story-cards`,
    });
  }
  return found;
};
