// When the bridge says `can_add` is false (a PR that isn't the viewer's), the tools are hidden and existing notes are read-only text.
// No DOM or Preact here, so node tests can use fixSummary and takesNotes.
import { plural } from '@once-upon-a-diff/terms/text';
import type { FixNote, FixesView } from '@once-upon-a-diff/contracts/types';

export type FixSummary = { drafts: number; send: string | null; counts: string };

/** {drafts, send, counts}: how many notes a send takes, its button's label (null with none), and the tally. */
export function fixSummary({ notes, to }: Pick<FixesView, 'notes' | 'to'>): FixSummary {
  const count = (state: FixNote['state']) => notes.filter((note) => note.state === state).length;
  const drafts = count('draft');
  const sent = count('sent');
  const fixed = count('fixed');
  return {
    drafts,
    send: drafts ? `Send ${plural(drafts, 'note')}${to ? ` to ${to.consumer}` : ''}` : null,
    counts: [drafts && `${drafts} to send`, sent && `${sent} sent`, fixed && `${fixed} fixed`]
      .filter(Boolean)
      .join(' · '),
  };
}

/** New notes can be added: not before the bridge's view is in, and not on a PR that isn't the viewer's own. */
export const takesNotes = (view: Pick<FixesView, 'can_add'> | null): boolean =>
  !!view && view.can_add !== false;
