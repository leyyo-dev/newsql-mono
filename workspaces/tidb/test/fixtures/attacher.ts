// A stand-in for another package: its folder is registered as a package in the tests.
import { NewsqlTidb, type NewsqlTidbSetup } from '@leyyo/newsql-tidb';

/** Creates a setup of the driver from this package's own code. */
export function createHere(name: string): NewsqlTidbSetup {
  return NewsqlTidb.create(name);
}

/** Attaches a setup from this package's own code. */
export function attachHere(setup: { attach(): unknown }): unknown {
  return setup.attach();
}
