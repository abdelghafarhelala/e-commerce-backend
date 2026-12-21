import type { CommandStartedEvent } from 'mongodb';
import { Connection } from 'mongoose';

/**
 * One database question, as MongoDB's profiler saw it (Phase 6, Step 2).
 * Same fields as bench/explain.mjs, so tests and the bench speak one language.
 */
export interface ProfiledQuery {
  /** "products", "categories", ... */
  collection: string;
  /**
   * Reads: "find", "count", "aggregate", "distinct".
   * Writes: "insert", "update", "remove", "findAndModify".
   */
  kind: string;
  /** MongoDB's one-line plan, e.g. "IXSCAN { status: 1, createdAt: -1 }". */
  plan: string;
  /** true = MongoDB had to sort the results itself (the slow SORT stage). */
  sortInMemory: boolean;
  /** Index entries read. */
  keysRead: number;
  /** Documents read. */
  docsRead: number;
  /** Documents returned. */
  returned: number;
}

interface ProfileEntry {
  ns: string;
  op: string;
  command?: Record<string, unknown>;
  planSummary?: string;
  hasSortStage?: boolean;
  keysExamined?: number;
  docsExamined?: number;
  nreturned?: number;
}

/**
 * Runs `fn` with MongoDB's profiler on, and returns every database question
 * it caused, in order. Works because each Jest worker has its OWN test
 * database (Phase 10, Step 4) and runs one file at a time: nothing else
 * talks to this database meanwhile.
 *
 * Why the profiler and not explain()? explain() needs a COPY of the query,
 * and a copy can drift from what the code really sends. The profiler records
 * the real thing, so when someone changes a query, these tests see it.
 */
export async function captureQueries(
  connection: Connection,
  fn: () => Promise<unknown>,
): Promise<ProfiledQuery[]> {
  const db = connection.db;
  if (!db || !db.databaseName.endsWith('_test')) {
    throw new Error('captureQueries only runs on a *_test database');
  }

  // The log can only be emptied while the profiler is off.
  await db.command({ profile: 0 });
  await db
    .collection('system.profile')
    .drop()
    .catch(() => undefined);
  await db.command({ profile: 2 });
  try {
    await fn();
  } finally {
    await db.command({ profile: 0 });
  }
  await profileSettled(db);

  const entries = await db
    .collection<ProfileEntry>('system.profile')
    .find({ op: { $in: ['query', 'command', 'insert', 'update', 'remove'] } })
    .sort({ ts: 1 })
    .toArray();

  return entries
    .map((entry) => {
      const command = entry.command ?? {};
      const kind = command.find
        ? 'find'
        : command.aggregate
          ? 'aggregate'
          : command.count
            ? 'count'
            : command.distinct
              ? 'distinct'
              : command.findAndModify || command.findandmodify
                ? 'findAndModify'
                : entry.op;
      return {
        collection: entry.ns.split('.').slice(1).join('.'),
        kind,
        plan: entry.planSummary ?? '',
        sortInMemory: Boolean(entry.hasSortStage),
        keysRead: entry.keysExamined ?? 0,
        docsRead: entry.docsExamined ?? 0,
        returned: entry.nreturned ?? 0,
      };
    })
    .filter(
      (q) =>
        !q.collection.startsWith('system.') &&
        q.collection !== '$cmd' &&
        [...READS, ...WRITES].includes(q.kind),
    );
}

/**
 * Phase 10, Step 3: the flaky-test hunt (5 full parallel runs) found these
 * captures missing ONE entry, once in 5 runs: never an extra one, and not
 * always the same query. The likely reason: MongoDB can write a profile
 * entry a moment AFTER the answer reached us, and on a busy computer (4 test
 * workers) we read the log too early. So wait until the log stops growing:
 * a wait for a condition, not a fixed sleep (at most 2 seconds).
 */
async function profileSettled(db: NonNullable<Connection['db']>) {
  const profile = db.collection('system.profile');
  const deadline = Date.now() + 2000;
  let last = -1;
  let stableReads = 0;
  while (stableReads < 3 && Date.now() < deadline) {
    const now = await profile.estimatedDocumentCount();
    stableReads = now === last ? stableReads + 1 : 0;
    last = now;
    await new Promise((r) => setTimeout(r, 15));
  }
}

const READS = ['find', 'aggregate', 'count', 'distinct'];
const WRITES = ['insert', 'update', 'remove', 'findAndModify'];

/**
 * How many database questions `fn` asked, split into reads and writes, and
 * per collection (Phase 6, Step 7: proving there is no N+1).
 *
 * Counted on OUR side, not from the profiler. The
 * MongoDB driver can announce every command it sends ("command monitoring":
 * a `commandStarted` event per command). We listen while `fn` runs.
 *
 * Why not the profiler, like captureQueries? Under load (4 test workers) the
 * profiler sometimes DROPS an entry: MongoDB does not promise to log them all.
 * A test that compared 5 product lines with 1 then saw 8 reads instead of 9,
 * about once in 7 full runs. Seen side by side, the driver had sent the 9th
 * read and the profiler log never got it, however long we waited. The
 * driver's events have no such gap and no timing: a command is counted the
 * moment it is sent. (captureQueries keeps the profiler: only MongoDB knows
 * which index a query used.)
 *
 * Needs `monitorCommands=true` in MONGO_URI (test/setup-env.ts does that):
 * the driver decides it once, when it opens each connection.
 */
export async function countQueries(
  connection: Connection,
  fn: () => Promise<unknown>,
): Promise<{
  reads: number;
  writes: number;
  byCollection: Record<string, number>;
}> {
  const db = connection.db;
  if (!db || !db.databaseName.endsWith('_test')) {
    throw new Error('countQueries only runs on a *_test database');
  }
  const client = connection.getClient();
  if (!client.options.monitorCommands) {
    throw new Error(
      'countQueries needs monitorCommands=true in MONGO_URI (see test/setup-env.ts)',
    );
  }

  const counts = { reads: 0, writes: 0 };
  const byCollection: Record<string, number> = {};
  const onCommand = (event: CommandStartedEvent) => {
    if (event.databaseName !== db.databaseName) {
      return;
    }
    const kind = KIND_OF_COMMAND[event.commandName];
    const collection: unknown = event.command[event.commandName];
    if (
      !kind ||
      typeof collection !== 'string' ||
      collection.startsWith('system.')
    ) {
      return;
    }
    // Same unit as the profiler (and as before): ONE question per update or
    // delete statement. A bulkWrite with 3 updates is 1 command, 3 questions.
    const statements = event.command[STATEMENTS_OF[event.commandName] ?? ''];
    const questions = Array.isArray(statements) ? statements.length : 1;
    counts[kind] += questions;
    byCollection[collection] = (byCollection[collection] ?? 0) + questions;
  };

  client.on('commandStarted', onCommand);
  try {
    await fn();
  } finally {
    client.off('commandStarted', onCommand);
  }
  return { ...counts, byCollection };
}

/** Driver command name -> read or write. Anything else is not counted. */
const KIND_OF_COMMAND: Record<string, 'reads' | 'writes'> = {
  find: 'reads',
  aggregate: 'reads',
  count: 'reads',
  distinct: 'reads',
  insert: 'writes',
  update: 'writes',
  delete: 'writes',
  findAndModify: 'writes',
};

/** Commands that carry several statements: where the list is. */
const STATEMENTS_OF: Record<string, string> = {
  update: 'updates',
  delete: 'deletes',
};

/** The one `find` on `collection` in a capture (fails loudly if not exactly one). */
export function onlyFind(
  queries: ProfiledQuery[],
  collection: string,
): ProfiledQuery {
  const finds = queries.filter(
    (q) => q.collection === collection && q.kind === 'find',
  );
  if (finds.length !== 1) {
    throw new Error(
      `Expected exactly 1 find on ${collection}, got ${finds.length}: ` +
        JSON.stringify(queries, null, 2),
    );
  }
  return finds[0];
}
