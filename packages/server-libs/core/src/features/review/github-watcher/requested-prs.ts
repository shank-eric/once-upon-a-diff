import { WatcherState } from './state.ts';

export class RequestedPrs extends WatcherState {
  /** Asks GitHub which open PRs wait on your review or are yours, unless it was asked lately. Doesn't wait. */
  kickRequested(now: number): void {
    if (this.asked && now - this.asked.at < this.cacheMs) {
      return;
    }
    this.asked = { at: now, list: this.asked?.list || [] };
    const seq = ++this.askedSeq;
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
      .finally(() => this.running.delete(job));
    this.running.add(job);
  }
}
