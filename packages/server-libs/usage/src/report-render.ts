import { etClock, spanText } from './days.ts';
import { type Report } from './report-types.ts';

const pct = (part: number, whole: number) => (whole ? `${Math.round((100 * part) / whole)}%` : '-');

/** The report as text (or markdown tables with `md`). */
export function renderReport(
  report: Report,
  opts: { md?: boolean; bridgeNote?: string } = {},
): string {
  const lines: string[] = [];
  const span = spanText(new Date(report.to).getTime() - new Date(report.from).getTime());
  headerLines(lines, report, span, opts.bridgeNote);
  areaTable(lines, report, opts.md);
  zeroSections(lines, report, span);
  topLines(lines, report);
  sinceLastLines(lines, report);
  return lines.join('\n');
}

/** What the report covers and how much data it has: the window, each source, and the warnings. */
function headerLines(lines: string[], report: Report, span: string, bridgeNote?: string): void {
  lines.push(`Usage report, ${etClock(report.generatedAt)}`);
  lines.push(
    `Window: ${etClock(report.from)} to ${etClock(report.to)} (${span} of data${report.narrowed ? ', counts narrowed by --since, coverage is still since the start' : ''}).`,
  );
  const { bridge, cli, actions } = report.sources;
  lines.push(
    `Sources: bridge ${bridge.lastFlush ? `flushed ${etClock(bridge.lastFlush)}, ${bridge.starts} start(s)` : 'no data'}; CLI coverage ${cli.lastFlush ? `last new data ${etClock(cli.lastFlush)}` : 'no data'}, ${report.cliRuns} runs logged; counts ${actions.lastFlush ? `flushed ${etClock(actions.lastFlush)}` : 'no data'}.`,
  );
  if (bridgeNote) {
    lines.push(bridgeNote);
  }
  if (report.partial) {
    lines.push(
      `PARTIAL: under a week of data. A zero is weak evidence; a hit is solid. Coverage is function level unless \`usage on --lines\` was set.`,
    );
  }
  if (report.unmatched || report.unknownDropped) {
    lines.push(
      `Not counted by name: ${report.unmatched} unmatched call(s), ${report.unknownDropped} unknown action name(s) dropped.`,
    );
  }
  lines.push('');
}

/** One row per feature area, in a text table or a markdown one. */
function areaTable(lines: string[], report: Report, markdown?: boolean): void {
  const sep = markdown ? ' | ' : '  ';
  const row = (cells: (string | number)[]) =>
    markdown
      ? `| ${cells.join(sep)} |`
      : cells
          .map((cell, i) => (i === 0 ? String(cell).padEnd(36) : String(cell).padStart(14)))
          .join('');
  lines.push(
    row([
      'Area',
      'code lines',
      'never ran',
      'files unseen',
      'route calls',
      'cmd runs',
      'UI counts',
    ]),
  );
  if (markdown) {
    lines.push('|---|---|---|---|---|---|---|');
  }
  for (const area of report.areas) {
    lines.push(
      row([
        area.area,
        area.codeLines || '-',
        area.codeLines
          ? `${area.uncoveredLines} (${pct(area.uncoveredLines, area.codeLines)})`
          : '-',
        area.files ? `${area.neverLoaded.length}/${area.files}` : '-',
        area.routeCalls,
        area.commandRuns,
        area.actionCounts,
      ]),
    );
  }
}

/** What has no evidence of use, by kind, then the files with the most code that never ran and the growth by day. */
function zeroSections(lines: string[], report: Report, span: string): void {
  const section = (title: string, items: string[]) => {
    if (items.length) {
      lines.push('', `${title} (${items.length}):`, ...items.map((item) => `  ${item}`));
    }
  };
  const evidence = `0 in ${span}`;
  section(
    `Routes with no calls, ${evidence} (polled routes left out)`,
    report.areas.flatMap((left) => left.routesZero.map((key) => `${key}  [${left.area}]`)),
  );
  section(
    `CLI commands with no runs, ${evidence}`,
    report.areas.flatMap((left) => left.commandsZero.map((name) => `${name}  [${left.area}]`)),
  );
  section(
    `UI actions with no counts, ${evidence}`,
    report.areas.flatMap((left) => left.actionsZero.map((name) => `${name}  [${left.area}]`)),
  );
  section(
    'Files never loaded (node side)',
    report.areas.flatMap((left) => left.neverLoaded.map((file) => `${file}  [${left.area}]`)),
  );
  const biggest = report.files
    .filter((file) => file.uncovered !== null && file.uncovered > 0)
    .sort((left, right) => (right.uncovered ?? 0) - (left.uncovered ?? 0))
    .slice(0, 15)
    .map(
      (file) =>
        `${file.path}: ${file.uncovered}/${file.codeLines} lines never ran${file.stale ? ' (older version of the file)' : ''}`,
    );
  section('Most code that never ran in loaded files', biggest);
  if (report.growth.length) {
    lines.push(
      '',
      `Never-ran lines by day: ${report.growth.map((point) => `${point.day} ${point.uncovered}`).join(', ')}`,
    );
  }
}

/** The most used routes, UI actions and commands. */
function topLines(lines: string[], report: Report): void {
  const top = (table: Record<string, number>) =>
    Object.entries(table)
      .sort((left, right) => right[1] - left[1])
      .slice(0, 8)
      .map(([name, total]) => `${name} ${total}`)
      .join(', ');
  lines.push(
    '',
    `Top routes: ${top(report.routes) || 'none yet'}`,
    `Top UI actions: ${top(report.ui) || 'none yet'}`,
    `Top commands: ${top(report.commands) || 'none yet'}`,
  );
}

/** What changed since the last saved report, or why there is nothing to compare with. */
function sinceLastLines(lines: string[], report: Report): void {
  if (report.since_last) {
    const last = report.since_last;
    lines.push('', `Since the last report (${etClock(last.at)}):`);
    lines.push(
      `  newly covered lines: ${
        Object.entries(last.newlyCoveredLines)
          .map(([area, total]) => `${area} ${total}`)
          .join(', ') || 'none'
      }`,
    );
    lines.push(`  first hits on things that had none: ${last.firstHits.join(', ') || 'none'}`);
    lines.push(
      `  biggest movers: ${last.movers.map((mover) => `${mover.name} +${mover.delta}`).join(', ') || 'none'}`,
    );
    lines.push(`  bridge restarts: ${last.newRestarts}`);
  } else {
    lines.push(
      '',
      report.narrowed
        ? 'No earlier report to compare with (a report narrowed by --since is not saved).'
        : 'No earlier report to compare with (this one is saved for the next).',
    );
  }
}
