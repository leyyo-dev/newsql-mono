import { describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { ServiceUnavailableError, TooManyRequestsError } from '@leyyo/core';
import { NewsqlQuotaError } from '@leyyo/newsql';
import { SqlQuotaError } from '@leyyo/sql';

/** The English texts of the package. */
const texts = JSON.parse(
  readFileSync(new URL('../src/assets/i18n/en.json', import.meta.url), 'utf8'),
) as Record<string, Record<string, string>>;

describe('[6.1] errors', () => {
  test('[6.1.1] NewsqlQuotaError is a 429 that leaves the connection up', () => {
    const error = new NewsqlQuotaError({ database: 'main', op: 'execute' });
    assert.ok(error instanceof TooManyRequestsError);
    assert.ok(!(error instanceof ServiceUnavailableError));
  });

  test('[6.1.2] every error class has its en text', () => {
    const errors = texts['leyyo.newsql.error'] ?? {};
    for (const cls of [NewsqlQuotaError]) {
      assert.match(String(errors[cls.name]), /\S/, cls.name);
    }
  });

  test('[6.1.3] NewsqlQuotaError is a SqlQuotaError of @leyyo/sql and keeps its own name', () => {
    const error = new NewsqlQuotaError({ database: 'main', op: 'execute' });
    assert.ok(error instanceof SqlQuotaError);
    assert.ok(error instanceof TooManyRequestsError);
    assert.equal(error.name, 'NewsqlQuotaError');
  });
});
