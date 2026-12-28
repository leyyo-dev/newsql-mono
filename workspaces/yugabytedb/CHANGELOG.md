# Changelog

## 2.0.31 (2026-12-28)

leyyo build and leyyo extract in place of the build chain and leyyo gen (cli-1087)

## 2.0.30 (2026-12-28)

the leyyo files stand in src/leyyo/ and names are FQN.of (fil.2); the system files are the ones every repository shares (tol.3.1); every lint rule of leyyo is on

## 2.0.29 (2026-12-25)

newsql: opening and closing at the same time, retries of transactions

## 2.0.28 (2026-12-24)

READMEs: the lists of environment keys, errors, codes and literals written by leyyo-build lists and checked with the others (broker-11)

## 2.0.27 (2026-12-23)

real-server fixes: ClickHouse statement limit kept by the driver; Firebird schema statements retried on a metadata conflict; CockroachDB INT contract (columnar-257, sql-450, newsql-148)

## 2.0.26 (2026-12-23)

tests: suites against real servers record their run with vitestKit.useRealRun (site-33)

## 2.0.25 (2026-12-23)

newsql: the knex types of CockroachDB, YugabyteDB and TiDB join an open transaction (sql-423)

## 2.0.24 (2026-12-23)

newsql: activeNative, the client of the open transaction, on the four drivers (sql-418); lazy test follows the pool's read

## 2.0.23 (2026-12-18)

newsql: Spanner PG dialect, emulatorHost, partitioned DML, mutations, stale reads (newsql-4); YugabyteDB constraint names (newsql-106)

## 2.0.22 (2026-12-16)

sql-t283 on TiDB, CockroachDB and YugabyteDB (newsql-106)

## 2.0.21 (2026-12-16)

Spanner refuses savepoints (sql-11); config tests reset the config of a real-server run

## 2.0.20 (2026-12-16)

Mapped errors carry connection and driver (dsr.10.4); CockroachDB 40003 and YugabyteDB's unknown outcomes are isAmbiguous (newsql-7)

## 2.0.19 (2026-12-14)

Add the since records of the config keys
