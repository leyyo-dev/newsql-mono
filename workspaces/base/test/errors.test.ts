import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { ServiceUnavailableError, TooManyRequestsError } from '@leyyo/core';
import { NewsqlQuotaError } from '@leyyo/newsql';

/** The English texts of the package. */
const texts = JSON.parse(
  readFileSync(new URL('../src/assets/i18n/en.json', import.meta.url), 'utf8'),
) as Record<string, Record<string, string>>;

describe('[6.1] errors', () => {
  it('[6.1.1] NewsqlQuotaError is a 429 that leaves the connection up', () => {
    const error = new NewsqlQuotaError({ database: 'main', op: 'execute' });
    expect(error).toBeInstanceOf(TooManyRequestsError);
    expect(error).not.toBeInstanceOf(ServiceUnavailableError);
  });

  it('[6.1.2] every error class has its en text', () => {
    const errors = texts['leyyo.newsql.error'] ?? {};
    for (const cls of [NewsqlQuotaError]) {
      expect(errors[cls.name], cls.name).toMatch(/\S/);
    }
  });
});
