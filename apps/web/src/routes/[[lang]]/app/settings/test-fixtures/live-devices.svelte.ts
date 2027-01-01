import type { FunctionReturnType } from 'convex/server';
import type { api } from '@repo/backend/convex/_generated/api.js';

/** The live list of devices, as `useQuery` returns it. */
export const liveDevices = $state<{
	data: Array<FunctionReturnType<typeof api.account.devices.list>[number]>;
}>({ data: [] });
