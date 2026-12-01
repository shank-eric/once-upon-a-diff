/** The board build's worker thread (started by worker-host.ts through the adapters' runInWorker): answers each pass request with its reply or its failure. */
import { serveWorker } from '@once-upon-a-diff/adapters/worker';
import { PassFailed, errorText, PassRunner, type PassMessage, type PassRequest } from './pass.ts';

const runner = new PassRunner();

serveWorker(async (request: PassRequest): Promise<PassMessage> => {
  try {
    return { id: request.id, ok: true, reply: await runner.run(request) };
  } catch (error) {
    return {
      id: request.id,
      ok: false,
      error: errorText(error),
      kicks: error instanceof PassFailed ? error.kicks : [],
    };
  }
});
