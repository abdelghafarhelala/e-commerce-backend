import type { INestApplicationContext } from '@nestjs/common';
import type { Db } from 'mongodb';

/**
 * Phase 9, Step 0: a small migration runner.
 *
 * The database remembers which migrations FINISHED, in the `migrations`
 * collection (one document per migration, `_id` = the file name without
 * `.ts`). `run()` runs, in id order (ids start with a date), every migration
 * that isn't recorded yet, and records each one when it ends.
 *
 * - A migration that throws is NOT recorded, and the ones after it don't
 *   start: the next run tries it again. That's safe because every migration
 *   is "run twice, change nothing".
 * - A lock document (`_id: 'lock'`) makes sure only one run happens at a
 *   time. A crashed run's lock expires after 30 minutes.
 */

export interface MigrationContext {
  db: Db;
  /** The Nest app, for migrations that reuse a service (product summary). */
  app?: INestApplicationContext;
  log: (line: string) => void;
}

export interface Migration {
  /** The file name without `.ts`, e.g. `2026-12-16-product-brand-key`. */
  id: string;
  description: string;
  up: (ctx: MigrationContext) => Promise<void>;
}

export interface MigrationRecord {
  _id: string;
  ranAt: Date;
  ms: number;
}

interface LockDoc {
  _id: 'lock';
  owner: string;
  takenAt: Date;
  expiresAt: Date;
}

export const MIGRATIONS_COLLECTION = 'migrations';
const LOCK_ID = 'lock';
export const LOCK_MINUTES = 30;

export class MigrationLockedError extends Error {
  constructor(lock: { owner: string; takenAt: Date; expiresAt: Date }) {
    super(
      `Another migration run holds the lock (${lock.owner}, since ${lock.takenAt.toISOString()}). ` +
        `Wait for it to finish; a crashed run's lock expires at ${lock.expiresAt.toISOString()}.`,
    );
    this.name = 'MigrationLockedError';
  }
}

export interface MigrationStatus {
  done: MigrationRecord[];
  pending: string[];
  lock: { owner: string; takenAt: Date; expiresAt: Date } | null;
}

function sortById(migrations: Migration[]): Migration[] {
  const ids = new Set<string>();
  for (const m of migrations) {
    if (m.id === LOCK_ID || ids.has(m.id)) {
      throw new Error(`Bad or duplicate migration id "${m.id}"`);
    }
    ids.add(m.id);
  }
  return [...migrations].sort((a, b) => a.id.localeCompare(b.id));
}

export class MigrationRunner {
  private readonly owner = `pid ${process.pid} @ ${new Date().toISOString()} #${Math.random().toString(36).slice(2, 8)}`;

  constructor(
    private readonly db: Db,
    private readonly migrations: Migration[],
    private readonly options: {
      app?: INestApplicationContext;
      log?: (line: string) => void;
    } = {},
  ) {}

  private get records() {
    // The lock lives in the same collection, so both shapes are allowed.
    return this.db.collection<MigrationRecord | LockDoc>(MIGRATIONS_COLLECTION);
  }

  private log(line: string) {
    (this.options.log ?? console.log)(line);
  }

  /** What ran, what's pending, who holds the lock. Writes nothing. */
  async status(): Promise<MigrationStatus> {
    const docs = await this.records.find({}).toArray();
    const lockDoc = docs.find((d): d is LockDoc => d._id === LOCK_ID);
    const done = docs
      .filter((d): d is MigrationRecord => d._id !== LOCK_ID)
      .sort((a, b) => a._id.localeCompare(b._id));
    const doneIds = new Set(done.map((d) => d._id));
    return {
      done,
      pending: sortById(this.migrations)
        .map((m) => m.id)
        .filter((id) => !doneIds.has(id)),
      lock: lockDoc
        ? {
            owner: lockDoc.owner,
            takenAt: lockDoc.takenAt,
            expiresAt: lockDoc.expiresAt,
          }
        : null,
    };
  }

  /** Runs every pending migration, in order. Returns the ids it ran. */
  async run(): Promise<string[]> {
    await this.takeLock();
    const ran: string[] = [];
    try {
      const { pending } = await this.status();
      const byId = new Map(this.migrations.map((m) => [m.id, m]));
      if (!pending.length) {
        this.log('Nothing to migrate: every migration already ran.');
      }
      for (const id of pending) {
        const migration = byId.get(id)!;
        this.log(`→ ${id}: ${migration.description}`);
        const started = Date.now();
        // Throws => not recorded, and the loop stops here.
        await migration.up({
          db: this.db,
          app: this.options.app,
          log: (line) => this.log(`   ${line}`),
        });
        const ms = Date.now() - started;
        await this.records.insertOne({ _id: id, ranAt: new Date(), ms });
        this.log(`✓ ${id} (${ms} ms)`);
        ran.push(id);
      }
      return ran;
    } finally {
      await this.releaseLock();
    }
  }

  /**
   * Records every migration as done WITHOUT running it. For a database that
   * was just built from scratch by the seed: it already has today's shape.
   */
  async markAllAsRun(): Promise<void> {
    const now = new Date();
    for (const m of this.migrations) {
      await this.records.updateOne(
        { _id: m.id },
        { $setOnInsert: { ranAt: now, ms: 0 } },
        { upsert: true },
      );
    }
  }

  private async takeLock(): Promise<void> {
    const now = new Date();
    const lock: LockDoc = {
      _id: LOCK_ID,
      owner: this.owner,
      takenAt: now,
      expiresAt: new Date(now.getTime() + LOCK_MINUTES * 60_000),
    };
    try {
      // _id is unique: of two runs inserting at once, exactly one succeeds.
      await this.records.insertOne(lock);
      return;
    } catch (error) {
      if ((error as { code?: number }).code !== 11000) throw error;
    }
    // Someone holds it. Take it over only if it expired (a crashed run).
    const takenOver = await this.records.findOneAndUpdate(
      { _id: LOCK_ID, expiresAt: { $lt: now } },
      { $set: lock },
    );
    if (takenOver) {
      this.log(
        `Took over an expired lock from ${(takenOver as LockDoc).owner}`,
      );
      return;
    }
    const current = (await this.records.findOne({ _id: LOCK_ID })) as LockDoc;
    throw new MigrationLockedError(
      current ?? { owner: 'unknown', takenAt: now, expiresAt: now },
    );
  }

  private async releaseLock(): Promise<void> {
    // Only OUR lock: never delete a lock another run took over.
    await this.records.deleteOne({ _id: LOCK_ID, owner: this.owner });
  }
}
