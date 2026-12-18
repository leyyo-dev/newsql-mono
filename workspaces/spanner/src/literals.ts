// The literals of the package get their FQNs here (the literal files hold only their
// lists): their texts are under these FQNs, and they are `literal` stereotypes.
import { defineLiteral } from '@leyyo/core';
import { NewsqlSpannerDialectItems } from './newsql-spanner-dialect.ts';
import { NewsqlSpannerMutationKindItems } from './newsql-spanner-mutation-kind.ts';
import { NewsqlSpannerTypeNameItems } from './newsql-spanner-type-name.ts';

defineLiteral(NewsqlSpannerTypeNameItems, 'leyyo.newsql.spanner.NewsqlSpannerTypeName');
defineLiteral(NewsqlSpannerDialectItems, 'leyyo.newsql.spanner.NewsqlSpannerDialect');
defineLiteral(NewsqlSpannerMutationKindItems, 'leyyo.newsql.spanner.NewsqlSpannerMutationKind');
