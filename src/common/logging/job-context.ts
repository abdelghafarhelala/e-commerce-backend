import { AsyncLocalStorage } from 'node:async_hooks';

/**
 * Phase 11, Step 0: the job's version of the request id. While a queue job
 * runs, every log line written by its code gets `jobId` and `job`
 * ("queue/name"), so "everything that happened in job 42" is one search.
 */
export interface JobContext {
  jobId: string;
  job: string;
}

const storage = new AsyncLocalStorage<JobContext>();

export function runInJobContext<T>(context: JobContext, fn: () => T): T {
  return storage.run(context, fn);
}

/** The running job, or undefined (an HTTP request, startup, a script). */
export function currentJob(): JobContext | undefined {
  return storage.getStore();
}
