import { describe, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';

// Counts the loads of the library: the factory runs when a module imports it the first time.
const library = vi.hoisted(() => ({ loads: 0 }));
vi.mock('@google-cloud/spanner', async (importOriginal) => {
  library.loads += 1;
  return importOriginal();
});

describe('the library', () => {
  test('[newsql-t110] the main entry loads no @google-cloud/spanner; /sdk gives it, the one the driver opens with', async () => {
    const driver = await import('@leyyo/newsql-spanner');
    assert.equal(typeof driver.NewsqlSpanner, 'function');
    assert.equal('spanner' in driver, false);
    assert.equal(library.loads, 0);
    const { spanner } = await import('@leyyo/newsql-spanner/sdk');
    assert.equal(typeof spanner.Spanner, 'function');
    assert.equal(library.loads, 1);
  });
});
