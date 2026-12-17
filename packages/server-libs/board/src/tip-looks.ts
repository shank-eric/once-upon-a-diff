import { commitOfAsync } from '@once-upon-a-diff/adapters/git';
import type { BoardLooks } from '@once-upon-a-diff/adapters/stores/board-looks';
import { TIPS_AT_ONCE } from './constants.ts';
import { tipFresh } from './looks/types.ts';
import type { LookEnv } from './looks/types.ts';

export class TipLooks {
  /** where each story's ref was last seen, looked up in the background (tipOf) */
  readonly kept = new Map<string, { at: number; tip: string | null; asking: boolean }>();

  private readonly waiting = new Map<string, { repo: string; ref: string }>();

  /** a tip changed since the snapshot was last dropped */
  private tipsMoved = false;

  private closed = false;

  private env: LookEnv;

  constructor(env: LookEnv) {
    this.env = env;
  }

  /**
   * Where a story's ref is, as the last background look saw it (Lookups.tipOf). The build never waits on git: the look
   * (git rev-parse) runs a few at a time (a refused ask waits its turn), at most every TIP_MS for a checkout and ref, and a tip that moved drops the kept
   * snapshot once the lookups in flight are in, so an approval the branch has left lapses on the next poll.
   */
  tipOf(repo: string, ref: string): string | null {
    const key = `${repo}\0${ref}`;
    const kept = this.kept.get(key);
    const now = Date.now();
    const due = !kept || !tipFresh(kept, now);
    if (due && this.slotFree()) {
      this.startTip(key, repo, ref);
    } else if (due) {
      this.waiting.set(key, { repo, ref });
    }
    return kept?.tip ?? null;
  }

  private slotFree(): boolean {
    return [...this.kept.values()].filter((one) => one.asking).length < TIPS_AT_ONCE;
  }

  private startTip(key: string, repo: string, ref: string): void {
    this.waiting.delete(key);
    this.kept.set(key, { at: Date.now(), tip: this.kept.get(key)?.tip ?? null, asking: true });
    this.askTip(key, repo, ref);
  }

  close(): void {
    this.closed = true;
    this.waiting.clear();
  }

  private startWaiting(): void {
    if (this.closed) {
      return;
    }
    for (const [key, { repo, ref }] of this.waiting) {
      if (!this.slotFree()) {
        return;
      }
      this.startTip(key, repo, ref);
    }
  }

  private askTip(key: string, repo: string, ref: string): void {
    const ask = this.env.spawned(this.env.host.options.tipOf, commitOfAsync);
    this.env.track(
      ask(repo, ref).then((answer) => {
        const last = this.kept.get(key);
        // a look git was killed in (under load) keeps the last answer; a ref git can't resolve is null, as on the page (the approval stands)
        const tip = answer.killed ? (last?.tip ?? null) : answer.tip;
        this.kept.set(key, { at: Date.now(), tip, asking: false });
        this.env.saveLooks();
        this.startWaiting();
        if (tip !== (last?.tip ?? null)) {
          this.tipsMoved = true;
        }
        if (this.tipsMoved && ![...this.kept.values()].some((one) => one.asking)) {
          this.tipsMoved = false;
          this.env.host.invalidate(); // a head that moved changes a card's column (an approval drops); background, so the last board is served while it rebuilds
        }
      }),
    );
  }

  load(entries: BoardLooks['tips']): void {
    for (const [key, one] of Object.entries(entries)) {
      this.kept.set(key, { ...one, asking: false });
    }
  }

  toFile(): BoardLooks['tips'] {
    const out: BoardLooks['tips'] = {};
    for (const [key, one] of this.kept) {
      out[key] = { at: one.at, tip: one.tip };
    }
    return out;
  }
}
