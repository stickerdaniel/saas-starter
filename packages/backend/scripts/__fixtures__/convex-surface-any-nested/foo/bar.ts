import { makeFunctionReference, type RegisteredMutation } from 'convex/server';
import { internalMutation, query } from '../_generated/server';

type InternalMutation = RegisteredMutation<'internal', Record<string, never>, Promise<null>>;

export const baz = query({ handler: async () => null });
export const keep: InternalMutation = internalMutation({ handler: async () => null });
export const forwarded = makeFunctionReference<'query'>('other:baz');
export type { InternalMutation };
