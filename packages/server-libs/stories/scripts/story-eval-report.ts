import type { Finding } from '../src/quality.ts';

export interface Result {
  name: string;
  chapters: number;
  words: number[];
  fails: Finding[];
  warns: Finding[];
  gate: string | null;
  work: string;
  costUsd: number | null;
  /** how long the model call took, its turns and output tokens (from claude's JSON), and how long the build gate took; null when unknown */
  seconds: number | null;
  turns: number | null;
  outputTokens: number | null;
  gateSeconds: number | null;
  error: string | null;
}

export const failedTelling = (result: Result) =>
  !!result.error || !!result.gate || result.fails.length > 0;

const spread = (words: number[]) => {
  const sorted = [...words].sort((left, right) => left - right);
  return sorted.length
    ? `${sorted[0]}/${sorted[Math.floor(sorted.length / 2)]}/${sorted.at(-1)}`
    : '-';
};

const gateWord = (result: Result) => {
  if (result.gate) {
    return 'REFUSED';
  }
  return result.error ? '-' : 'ok';
};

const whenKnown = (value: number | null, show: (known: number) => string) =>
  value === null ? '' : show(value);

const whenKnownOrNull = (value: number | null, round: (known: number) => number) =>
  value === null ? null : round(value);

const timeText = (result: Result) =>
  [
    whenKnown(result.seconds, (seconds) => `  ${Math.round(seconds)}s`),
    whenKnown(result.turns, (turns) => `  ${turns} turns`),
    whenKnown(result.outputTokens, (tokens) => `  ${(tokens / 1000).toFixed(1)}k out`),
    whenKnown(result.gateSeconds, (seconds) => `  gate ${seconds.toFixed(1)}s`),
  ].join('');

const findingLine = (finding: Finding) =>
  `  ${finding.level} ${finding.check}${finding.chapter ? ` (chapter ${finding.chapter})` : ''}: ${finding.message}\n`;

export function reportText(result: Result): string {
  const cost = whenKnown(result.costUsd, (usd) => `  $${usd.toFixed(2)}`);
  const lines = [
    `${result.name.padEnd(12)} ${result.chapters} chapters  words min/median/max ${spread(result.words)}  ${result.fails.length} fail  ${result.warns.length} warn  gate ${gateWord(result)}${cost}${timeText(result)}\n`,
  ];
  if (result.error) {
    lines.push(`  error: ${result.error}\n`);
  }
  if (result.gate) {
    lines.push(`  gate: ${result.gate}\n`);
  }
  lines.push(...[...result.fails, ...result.warns].map(findingLine));
  return lines.join('');
}

export function recordOf(result: Result, model: string | undefined, rulesHash: string) {
  return {
    source: `yarn eval:stories --record (claude -p, ${model})`,
    model,
    date: new Date().toISOString().slice(0, 10),
    rulesHash,
    costUsd: result.costUsd,
    seconds: whenKnownOrNull(result.seconds, Math.round),
    turns: result.turns,
    outputTokens: result.outputTokens,
    gateSeconds: whenKnownOrNull(result.gateSeconds, (seconds) => Math.round(seconds * 10) / 10),
  };
}
