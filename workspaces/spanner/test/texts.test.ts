import { describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { testMatch } from '@leyyo/core/testing';
import { readFileSync } from 'node:fs';
import { NewsqlSpannerTypeNameItems } from '@leyyo/newsql-spanner';

/** The English texts of the package. */
const texts = JSON.parse(
  readFileSync(new URL('../src/assets/i18n/en.json', import.meta.url), 'utf8'),
) as Record<string, Record<string, string>>;

describe('[5.1] texts', () => {
  test('[5.1.1] every NewsqlSpannerTypeName has its en text, and nothing else is there', () => {
    const literal = texts['leyyo.newsql.spanner.NewsqlSpannerTypeName'] ?? {};
    testMatch.same(Object.keys(literal).sort(), [...NewsqlSpannerTypeNameItems].sort());
    for (const value of NewsqlSpannerTypeNameItems) {
      assert.match(String(literal[value]), /\S/, value);
    }
    testMatch.same(Object.keys(texts), ['leyyo.newsql.spanner.NewsqlSpannerTypeName']);
  });
});
