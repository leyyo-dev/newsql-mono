// A stand-in for another package: its folder is registered as a package in the tests.
import { NewsqlYugabytedb, type NewsqlYugabytedbSetup } from '@leyyo/newsql-yugabytedb';

/** Creates a setup of the driver from this package's own code. */
export function createHere(name: string): NewsqlYugabytedbSetup {
  return NewsqlYugabytedb.create(name);
}

/** Attaches a setup from this package's own code. */
export function attachHere(setup: { attach(): unknown }): unknown {
  return setup.attach();
}
