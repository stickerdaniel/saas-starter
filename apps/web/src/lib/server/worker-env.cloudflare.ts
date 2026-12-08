import type { WorkerEnv } from './worker-env';

export const workerEnv = async (): Promise<WorkerEnv> => (await import('cloudflare:workers')).env;
