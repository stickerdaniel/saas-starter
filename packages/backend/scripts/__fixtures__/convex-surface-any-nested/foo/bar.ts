import { internalMutation, query } from '../_generated/server';

export const baz = query({ handler: async () => null });
export const keep = internalMutation({ handler: async () => null });
export const helper = 1;
