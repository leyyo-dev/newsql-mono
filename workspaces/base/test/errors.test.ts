import { describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { errorTexts, ServiceUnavailableError, TooManyRequestsError } from '@leyyo/core';
import { testMatch } from '@leyyo/core/testing';
import { NewsqlQuotaError } from '@leyyo/newsql';
import { SqlQuotaError } from '@leyyo/sql';

/** The English texts of the package. */
const texts = JSON.parse(
  readFileSync(new URL('../src/assets/i18n/en.json', import.meta.url), 'utf8'),
) as Record<string, Record<string, string>>;

describe('errors', () => {
  test('[newsql-t15] NewsqlQuotaError is a 429 that leaves the connection up', () => {
    const error = new NewsqlQuotaError({ connection: 'main', op: 'execute' });
    assert.ok(error instanceof TooManyRequestsError);
    assert.ok(!(error instanceof ServiceUnavailableError));
  });

  test('[newsql-t16] every error class has its en text', () => {
    const errors = texts['leyyo.newsql.error'] ?? {};
    for (const cls of [NewsqlQuotaError]) {
      assert.match(String(errors[cls.name]), /\S/, cls.name);
    }
  });

  test('[newsql-t17] NewsqlQuotaError is a SqlQuotaError of @leyyo/sql and keeps its own name', () => {
    const error = new NewsqlQuotaError({ connection: 'main', op: 'execute' });
    assert.ok(error instanceof SqlQuotaError);
    assert.ok(error instanceof TooManyRequestsError);
    assert.equal(error.name, 'NewsqlQuotaError');
  });

  test('[newsql-t155] a quota answers a caller with no connection or driver, while the service reads them', () => {
    const error = NewsqlQuotaError.from(new Error('busy'), {
      connection: 'main',
      driver: 'tidb',
      op: 'execute',
    });
    testMatch.like(error.params, { connection: 'main', driver: 'tidb', op: 'execute' });
    assert.ok(error.message.includes('main'));
    const json = error.toPublicJSON();
    assert.deepEqual(json.params, { op: 'execute' });
    assert.equal(
      json.message,
      'NewSQL database refused the statement: a limit was reached (execute)',
    );
    assert.equal(errorTexts.localize(error), json.message);
  });

  test('[newsql-t156] NewsqlQuotaError keeps every internal param of @leyyo/sql out of an answer', () => {
    const error = new NewsqlQuotaError({
      connection: 'main',
      driver: 'spanner',
      database: 'shop',
      constraint: 'uq_name',
      table: 'users',
      fields: ['email'],
      op: 'execute',
    });
    assert.deepEqual(error.toPublicJSON().params, { op: 'execute' });
    assert.deepEqual(new SqlQuotaError(error.params).toPublicJSON().params, { op: 'execute' });
    assert.equal(error.params['table'], 'users');
  });
});
