import type { ApiFromModules, FilterApi, FunctionReference } from 'convex/server';
import type * as foo from '../foo.js';
import type * as foo_bar from '../foo/bar.js';
declare const fullApi: ApiFromModules<{ foo: typeof foo; 'foo/bar': typeof foo_bar }>;
export declare const api: FilterApi<typeof fullApi, FunctionReference<any, 'public'>>;
export declare const internal: FilterApi<typeof fullApi, FunctionReference<any, 'internal'>>;
