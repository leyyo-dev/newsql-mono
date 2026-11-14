// A stand-in for another package: its folder is registered as a package in the tests.
import { NewsqlSpanner, type NewsqlSpannerSetup } from '@leyyo/newsql-spanner';

/** Creates a setup of the driver from this package's own code. */
export function createHere(name: string): NewsqlSpannerSetup {
  return NewsqlSpanner.create(name);
}

/** Attaches a setup from this package's own code. */
export function attachHere(setup: { attach(): unknown }): unknown {
  return setup.attach();
}
