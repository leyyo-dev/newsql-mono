// The literals of the package get their FQNs here (the literal files hold only their
// lists): their texts are under these FQNs, and they are `literal` stereotypes.
import { defineLiteral } from '@leyyo/core';
import { NewsqlSpannerDialectItems } from './newsql-spanner-dialect.ts';
import { NewsqlSpannerMutationKindItems } from './newsql-spanner-mutation-kind.ts';
import { NewsqlSpannerTypeNameItems } from './newsql-spanner-type-name.ts';
import { FQN } from './leyyo/namespace.ts';

defineLiteral(NewsqlSpannerTypeNameItems, FQN.of('NewsqlSpannerTypeName'));
defineLiteral(NewsqlSpannerDialectItems, FQN.of('NewsqlSpannerDialect'));
defineLiteral(NewsqlSpannerMutationKindItems, FQN.of('NewsqlSpannerMutationKind'));
