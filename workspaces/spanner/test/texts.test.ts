import { describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { testMatch } from '@leyyo/core/testing';
import { readFileSync } from 'node:fs';
import {
  NewsqlSpannerDialectItems,
  NewsqlSpannerMutationKindItems,
  NewsqlSpannerTypeNameItems,
} from '@leyyo/newsql-spanner';

/** The English texts of the package. */
const texts = JSON.parse(
  readFileSync(new URL('../src/assets/i18n/en.json', import.meta.url), 'utf8'),
) as Record<string, Record<string, string>>;

describe('texts', () => {
  test('[newsql-t74] every NewsqlSpannerTypeName has its en text, and only the literals of the package are there', () => {
    const literal = texts['leyyo.newsql.spanner.NewsqlSpannerTypeName'] ?? {};
    testMatch.same(Object.keys(literal).sort(), [...NewsqlSpannerTypeNameItems].sort());
    for (const value of NewsqlSpannerTypeNameItems) {
      assert.match(String(literal[value]), /\S/, value);
    }
    testMatch.same(Object.keys(texts).sort(), [
      'leyyo.newsql.spanner.NewsqlSpannerDialect',
      'leyyo.newsql.spanner.NewsqlSpannerMutationKind',
      'leyyo.newsql.spanner.NewsqlSpannerTypeName',
    ]);
  });

  test('[newsql-t138] every NewsqlSpannerDialect and NewsqlSpannerMutationKind has its en text, and nothing else is there', () => {
    for (const [fqn, items] of [
      ['leyyo.newsql.spanner.NewsqlSpannerDialect', NewsqlSpannerDialectItems],
      ['leyyo.newsql.spanner.NewsqlSpannerMutationKind', NewsqlSpannerMutationKindItems],
    ] as const) {
      const literal = texts[fqn] ?? {};
      testMatch.same(Object.keys(literal).sort(), [...items].sort());
      for (const value of items) {
        assert.match(String(literal[value]), /\S/, value);
      }
    }
  });
});
