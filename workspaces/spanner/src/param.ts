import { DeveloperError } from '@leyyo/core';
import {
  NewsqlSpannerTypeNameItems,
  type NewsqlSpannerTypeName,
} from './newsql-spanner-type-name.ts';

/**
 * A Spanner type of a parameter, in the names of `@google-cloud/spanner` (the `types` of its
 * statements): a scalar type, or an array of one.
 */
export type NewsqlSpannerType =
  NewsqlSpannerTypeName | { readonly type: 'array'; readonly child: NewsqlSpannerTypeName };

/**
 * A parameter whose Spanner type the caller gives, in the object of a statement's parameters:
 * `execute('UPDATE users SET age = @age WHERE id = @id', { id: 7, age: new NewsqlSpannerParam(null, 'int64') })`.
 * Spanner checks the type of every parameter against its use and never takes NULL of another type
 * (a STRING NULL fits only STRING, DATE and TIMESTAMP columns), and a null value says nothing of its
 * type: a null for any other column is given its type this way. The value is encoded as the
 * library encodes it (`spanner.Spanner.numeric(...)` and the like for the values it cannot tell).
 */
export class NewsqlSpannerParam {
  /** The value; `undefined` is sent as NULL. */
  readonly value: unknown;
  /** Its Spanner type. */
  readonly type: NewsqlSpannerType;

  /**
   * @param value The value; `undefined` is sent as NULL.
   * @param type Its Spanner type.
   * @throws {DeveloperError} `leyyo.sql.spanner.unknown-type` for a type that is not a
   *   `NewsqlSpannerTypeName` or an array of one.
   */
  constructor(value: unknown, type: NewsqlSpannerType) {
    const name: unknown =
      typeof type === 'object' && (type as { type?: unknown }).type === 'array'
        ? (type as { child?: unknown }).child
        : type;
    if (!(NewsqlSpannerTypeNameItems as readonly unknown[]).includes(name)) {
      throw new DeveloperError(
        'leyyo.sql.spanner.unknown-type',
        'The type of a Spanner parameter is not one of NewsqlSpannerTypeName or an array of one',
        {
          type: JSON.stringify(type),
          hint: `A Spanner type is one of ${NewsqlSpannerTypeNameItems.join(', ')}, or { type: 'array', child } of one; Spanner has no arrays of arrays.`,
          fix: "Name the type as @google-cloud/spanner does: new NewsqlSpannerParam(null, 'int64'), new NewsqlSpannerParam(null, { type: 'array', child: 'string' }).",
        },
      );
    }
    this.value = value;
    this.type = type;
  }
}
