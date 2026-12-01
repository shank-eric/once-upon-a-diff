/**
 * Runs a file in a worker thread: the one place the engine starts one (an adapter, like a child process). The caller owns the
 * protocol: what it posts and what comes back. The thread is unref'd, so an idle worker never keeps the process alive; `hold(true)` keeps it alive while a reply is awaited.
 */
import { parentPort, SHARE_ENV, Worker } from 'node:worker_threads';

/** What comes back from the thread. */
export interface WorkerHandlers {
  message(value: unknown): void;
  /** the thread threw outside a message handler, or could not start */
  failed(error: Error): void;
  /** the thread ended (a terminate, a crash or a clean exit) */
  exited(code: number): void;
}

/** A running worker thread. */
export interface WorkerThread {
  post(value: unknown): void;
  /** keeps the process alive while true (a reply is awaited); an idle thread is not held */
  hold(held: boolean): void;
  /** stops the thread at once, whatever it is running (a sync loop included) */
  terminate(): Promise<void>;
}

/** Starts `entry` (a file URL) in a worker thread that shares this process's environment. */
export function runInWorker(entry: URL, handlers: WorkerHandlers): WorkerThread {
  const worker = new Worker(entry, { env: SHARE_ENV });
  worker.unref();
  worker.on('message', (value: unknown) => handlers.message(value));
  worker.on('error', (error: Error) => handlers.failed(error));
  worker.on('exit', (code: number) => handlers.exited(code));
  return {
    post: (value) => worker.postMessage(value),
    hold: (held) => (held ? worker.ref() : worker.unref()),
    terminate: async () => {
      await worker.terminate();
    },
  };
}

/** The thread's own side: answers each message the starter posts with what `handle` returns (the handler turns its own failure into a reply, so it never throws). */
export function serveWorker<Request>(handle: (request: Request) => Promise<unknown>): void {
  parentPort?.on('message', (request: Request) => {
    handle(request).then((reply) => parentPort?.postMessage(reply));
  });
}
