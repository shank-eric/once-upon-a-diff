/** What a board card says and offers for its story's unread answers, apart from the markup (bridge/public/board.ts). */
import type { BoardCard } from '@once-upon-a-diff/contracts/types';

export interface AnswerBits {
  /** unread answers to the reviewer's questions in the card's story */
  answers: number;
  /** the chip's text, or null with none */
  chip: string | null;
  /** Open story as the button (it is the next step), as a quiet link (a story, not the next step), or not at all */
  tone: 'loud' | 'quiet' | null;
  /** appended to a PR story's link, so the panel opens with the Ask dock open */
  hash: string;
}

/** Is the card's story approved, so the card sits in Ready to ship? */
export const approvedToShip = (card: Pick<BoardCard, 'column' | 'story'>): boolean =>
  !!card.story?.approved_at && card.column === 'ship';

/** Is opening the story the card's next step (Ready, Error, a parked story, approved, or an answer to read)? */
const isNextStep = (
  card: Pick<BoardCard, 'column' | 'story' | 'story_ready'>,
  answers: number,
): boolean =>
  card.column === 'ready' ||
  card.column === 'error' ||
  !!card.story_ready ||
  approvedToShip(card) ||
  answers > 0;

/** How a card offers its story. A storyless review is opened by its Review button, unless an answer waits in it. */
function toneOf(
  card: Pick<BoardCard, 'column' | 'story' | 'story_ready' | 'review'>,
  answers: number,
): AnswerBits['tone'] {
  const story = card.story;
  if (!story || (story.storyless && !!card.review && answers === 0)) {
    return null;
  }
  if (isNextStep(card, answers)) {
    return 'loud';
  }
  return story.storyless ? null : 'quiet';
}

export function answerBits(
  card: Pick<BoardCard, 'column' | 'story' | 'story_ready' | 'review'>,
): AnswerBits {
  const answers = card.story?.unread_answers ?? 0;
  const plural = answers === 1;
  return {
    answers,
    chip: answers > 0 ? `${answers} unread ${plural ? 'answer' : 'answers'}` : null,
    tone: toneOf(card, answers),
    hash: answers > 0 ? '#ou-ask' : '',
  };
}
