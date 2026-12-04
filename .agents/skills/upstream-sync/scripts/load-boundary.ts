declare const ResolveMessage: new () => {
	readonly message: string;
	readonly specifier: string;
	readonly referrer: string;
};

export const E11_PREREQUISITE =
	'Before its first mapper command, a fork syncs to the parent of the move commit while flat and runs `bun install` there.';

export function refuseUnresolved(error: unknown): never {
	if (!(error instanceof ResolveMessage)) throw error;
	console.error(error.message);
	if (error.specifier) console.error(`specifier: ${error.specifier}`);
	if (error.referrer) console.error(`imported by: ${error.referrer}`);
	console.error(E11_PREREQUISITE);
	process.exit(2);
}

export async function loadModule(url: string): Promise<{ readonly default?: unknown }> {
	try {
		return await import(url);
	} catch (error) {
		return refuseUnresolved(error);
	}
}
