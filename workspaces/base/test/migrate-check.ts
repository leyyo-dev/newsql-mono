import { strict as assert } from 'node:assert';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { packageAssets, type DeveloperError } from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import type { SqlBase } from '@leyyo/sql';
import { migrations, sqlMigrate } from '@leyyo/sql-migrate';

/** The statements of the check in the database's own dialect. */
export interface MigrateCheckDialect {
  /** Creates the table of Velo's shops: `id` an integer key, `name` a text. */
  readonly create: (table: string) => string;
  /** Inserts the row `(id, name)` with the values written in, `name` quoted. */
  readonly insert: (table: string, id: number, name: string) => string;
  /** Drops the table. */
  readonly drop: (table: string) => string;
  /** Drops the history table. */
  readonly dropHistory: readonly string[];
  /**
   * Why the server cannot take two runs at once, when it cannot (the Spanner emulator runs one
   * schema change or read-write transaction at a time); one run then.
   */
  readonly oneRun?: string;
}

/**
 * The migrations of `@leyyo/sql-migrate` on a NewSQL server, shared by the drivers' tests: a SQL
 * file of two statements (a `;` inside a quoted name) and a step in code run once by version,
 * though two runs start at once (one where `oneRun` says why); a file changed after it ran stops the next run. `db` is open, its
 * name unique; the history is dropped before and after. A database without a lock of its own
 * (Spanner) needs a lock store of `@leyyo/lock` attached by the caller (`LockRecords`, `LockCache` or `locks.attach`).
 */
export async function migrateCheck(db: SqlBase, dialect: MigrateCheckDialect): Promise<void> {
  const appDir = mkdtempSync(join(tmpdir(), 'leyyo-newsql-migrate-'));
  packageAssets.useAppDir(appDir);
  const table = `velo_shops_${String(process.pid)}_${String(Date.now())}`;
  const file = join(appDir, `migrations/${db.tech}/${db.name}/V001__shops.sql`);
  const dropHistory = async (): Promise<void> => {
    for (const statement of dialect.dropHistory) {
      await db.execute(statement).catch(() => undefined);
    }
  };
  await dropHistory();
  try {
    const v1 = `${dialect.create(table)};\n${dialect.insert(table, 1, 'kadikoy; moda')};\n`;
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, v1);
    migrations.define({
      connection: db.name,
      version: 2,
      name: 'second-shop',
      up: async (d) => {
        await d.execute(dialect.insert(table, 2, 'besiktas'));
      },
    });
    const args = [`--${db.tech}`, db.name];
    const runs = await Promise.all(
      dialect.oneRun === undefined
        ? [sqlMigrate.migrate(args), sqlMigrate.migrate(args)]
        : [sqlMigrate.migrate(args)],
    );
    testMatch.same(runs.flatMap((r) => r[0]?.applied.map((a) => a.name) ?? []).sort(), [
      'second-shop',
      'shops',
    ]);
    const { rows } = await db.execute<{ name: string }>(`SELECT name FROM ${table} ORDER BY id`);
    testMatch.same(
      rows.map((r) => r.name),
      ['kadikoy; moda', 'besiktas'],
    );
    writeFileSync(file, `${v1}-- changed\n`);
    const error = await testTool.rejectionOf(sqlMigrate.migrate(args));
    assert.equal((error as DeveloperError).code, 'leyyo.migrate.changed-checksum');
  } finally {
    migrations.$testReset();
    await db.execute(dialect.drop(table)).catch(() => undefined);
    await dropHistory();
    rmSync(appDir, { recursive: true, force: true });
  }
}
