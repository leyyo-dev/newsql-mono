// The entry point imports this module before any other code of the package, so a second copy
// fails here, before it touches the shared registries. @leyyo/core comes first: it loads the
// Symbol.metadata polyfill the decorators of the package need.
import { packageGuard } from '@leyyo/core';

// The setup extends the setup of the driver it is built on and overrides attach(), so the frames of
// those packages belong to this one when the guard of the pool looks for the caller.
packageGuard.register('@leyyo/newsql-cockroachdb', import.meta.url, {
  buildsOn: ['@leyyo/sql-postgres', '@leyyo/sql'],
});
