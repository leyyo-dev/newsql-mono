import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { NewsqlSpannerTypeNameItems } from '@leyyo/newsql-spanner';

/** The English texts of the package. */
const texts = JSON.parse(
  readFileSync(new URL('../src/assets/i18n/en.json', import.meta.url), 'utf8'),
) as Record<string, Record<string, string>>;

describe('[5.1] texts', () => {
  it('[5.1.1] every NewsqlSpannerTypeName has its en text, and nothing else is there', () => {
    const literal = texts['leyyo.newsql.spanner.NewsqlSpannerTypeName'] ?? {};
    expect(Object.keys(literal).sort()).toEqual([...NewsqlSpannerTypeNameItems].sort());
    for (const value of NewsqlSpannerTypeNameItems) {
      expect(literal[value], value).toMatch(/\S/);
    }
    expect(Object.keys(texts)).toEqual(['leyyo.newsql.spanner.NewsqlSpannerTypeName']);
  });
});
