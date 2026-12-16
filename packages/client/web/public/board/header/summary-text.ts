import type { BoardColumn } from '/assets/types.ts';

export function summaryText(
  count: (id: BoardColumn) => number,
  statusSource: string,
  note: string,
): string {
  return [
    ...(count('backlog') ? [`${count('backlog')} in backlog`] : []),
    ...(count('thinking') ? [`${count('thinking')} thinking`] : []),
    `${count('working')} working`,
    `${count('waiting')} waiting`,
    ...(count('research') ? [`${count('research')} research`] : []),
    ...(count('checks') ? [`${count('checks')} in agent checks`] : []),
    ...(count('hold') ? [`${count('hold')} on hold`] : []),
    `${count('ready')} ready for your review`,
    ...(count('ship') ? [`${count('ship')} ready to ship`] : []),
    `${count('back')} back to you`,
    `status from ${statusSource}`,
    ...(note ? [note] : []),
  ].join(' · ');
}
