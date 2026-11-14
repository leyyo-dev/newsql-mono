// A stand-in for another package: its folder is registered as a package in the tests.
import { NewsqlCockroachdb, type NewsqlCockroachdbSetup } from '@leyyo/newsql-cockroachdb';

/** Creates a setup of the driver from this package's own code. */
export function createHere(name: string): NewsqlCockroachdbSetup {
  return NewsqlCockroachdb.create(name);
}

/** Attaches a setup from this package's own code. */
export function attachHere(setup: { attach(): unknown }): unknown {
  return setup.attach();
}
