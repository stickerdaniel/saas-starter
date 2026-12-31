import * as Layer from 'effect/Layer';
import * as Toolkit from 'effect/ai/Toolkit';
import type refs from '../_generated/refs';
import { AccountTools, AccountToolsLive } from './tools/account';
import type { McpEvent } from './events';
import { CommunityMessagePosted, CommunityTools, CommunityToolsLive } from './tools/community';

export const AppToolkit = Toolkit.merge(AccountTools, CommunityTools);

export const AppToolkitLive = (functions: typeof refs) =>
	Layer.mergeAll(AccountToolsLive(functions), CommunityToolsLive(functions));

export const AppEvents: readonly McpEvent[] = [CommunityMessagePosted];
