/**
 * The main thread's end of the board's worker thread: starts it on the first pass, sends one request at a time, and when a pass
 * runs past the limit (or the thread dies) stops the thread, so the next pass starts a fresh one. The caller's cache keeps the
 * generations; the worker holds only what a pass needs between builds.
 */
import { runInWorker, type WorkerThread } from '@once-upon-a-diff/adapters/worker';
import { PassFailed, type PassMessage, type PassReply, type PassRequest } from './pass.ts';

/** The one request in flight: how to settle it. */
interface Pending {
  id: number;
  settle(message: PassMessage): void;
  fail(error: Error): void;
}

export class PassHost {
  private entry: URL;

  private limitMs: number;

  private thread: WorkerThread | null = null;

  private pending: Pending | null = null;

  private nextId = 1;

  /** the requests run one after another: a build the cache forgot may still be sending its next pass */
  private tail: Promise<unknown> = Promise.resolve();

  /** how many threads were started (a test reads it to see a respawn) */
  started = 0;

  constructor(entry: URL, limitMs: number) {
    this.entry = entry;
    this.limitMs = limitMs;
  }

  /** Runs one pass in the worker; rejects when it fails, or after the limit (the thread is then stopped and the next call starts another). */
  run(request: Omit<PassRequest, 'id'>): Promise<PassReply> {
    const result = this.tail.then(() => this.exchange(request));
    this.tail = result.catch(() => undefined);
    return result;
  }

  /** Stops the thread (the board closing). */
  async close(): Promise<void> {
    const thread = this.thread;
    this.drop(new Error('board worker closed'));
    await thread?.terminate();
  }

  private exchange(request: Omit<PassRequest, 'id'>): Promise<PassReply> {
    const thread = this.thread ?? this.start();
    const id = this.nextId++;
    return new Promise<PassReply>((resolve, reject) => {
      const timer = setTimeout(() => {
        const minutes = Math.round(this.limitMs / 60000);
        this.drop(new Error(`board worker did not answer in ${minutes} min, restarted`), thread);
      }, this.limitMs);
      const done = (): void => {
        clearTimeout(timer);
        thread.hold(false);
        this.pending = null;
      };
      this.pending = {
        id,
        settle: (message) => {
          done();
          if (message.ok) {
            resolve(message.reply);
          } else {
            reject(new PassFailed(`board worker: ${message.error}`, message.kicks));
          }
        },
        fail: (error) => {
          done();
          reject(error);
        },
      };
      thread.hold(true);
      thread.post({ ...request, id });
    });
  }

  private start(): WorkerThread {
    this.started++;
    const thread: WorkerThread = runInWorker(this.entry, {
      message: (value) => {
        const message = value as PassMessage;
        if (this.thread === thread && this.pending?.id === message.id) {
          this.pending.settle(message);
        }
      },
      failed: (error) => this.drop(error, thread),
      exited: (code) => this.drop(new Error(`board worker exited (${code})`), thread),
    });
    this.thread = thread;
    return thread;
  }

  /** Forgets the thread (when it is `only`, if given, the current one), stops it and fails the request waiting on it. */
  private drop(error: Error, only?: WorkerThread): void {
    const thread = this.thread;
    if (!thread || (only && only !== thread)) {
      return;
    }
    this.thread = null;
    const pending = this.pending;
    pending?.fail(error);
    thread.terminate().catch(() => undefined);
  }
}
