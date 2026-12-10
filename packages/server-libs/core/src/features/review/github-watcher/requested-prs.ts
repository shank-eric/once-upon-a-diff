import { WatcherState } from './state.ts';

export class RequestedPrs extends WatcherState {
  /** Asks GitHub which open PRs wait on your review or are yours, unless it was asked lately or the newest ask is still out. Doesn't wait. */
  kickRequested(now: number): void {
    if (this.askPending === this.askedSeq || (this.asked && now - this.asked.at < this.cacheMs)) {
      return;
    }
    this.asked = { at: now, list: this.asked?.list || [] };
    const seq = ++this.askedSeq;
    this.askPending = seq;
    const job = this.checkRequested()
      .then((list) => {
        // asks can overlap (a refresh makes one while another is out): only the newest writes
        if (seq === this.askedSeq) {
          this.asked = { at: now, list };
          this.kept.requested = { at: now, list };
          this.save(now);
        }
      })
      .catch(() => undefined)
      .finally(() => {
        if (this.askPending === seq) {
          this.askPending = null;
        }
        this.running.delete(job);
      });
    this.running.add(job);
  }
}
