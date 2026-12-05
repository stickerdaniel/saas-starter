export interface WorkerEnv {
	readonly CF_VERSION_METADATA?: unknown;
}

export const workerEnv = async (): Promise<WorkerEnv | undefined> => undefined;
