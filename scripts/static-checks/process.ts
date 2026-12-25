import { Writable } from 'node:stream';
import {
	runSanitizedCommand,
	sanitizeTerminalField,
	type SanitizedCommandOptions,
	type SanitizedCommandResult
} from '../terminal-output';
import { colors, isBrief, showTitle } from './report';

/** Keep structured command lines below Windows' process argument limit. */
export function argumentBatches(
	files: string[],
	baseArguments: string[] = [],
	maxCharacters = 24_000,
	maxFiles = 100
): string[][] {
	const batches: string[][] = [];
	let batch: string[] = [];
	let characters = baseArguments.reduce((total, argument) => total + argument.length + 1, 0);

	for (const file of files) {
		const added = file.length + 1;
		if (batch.length > 0 && (batch.length >= maxFiles || characters + added > maxCharacters)) {
			batches.push(batch);
			batch = [];
			characters = baseArguments.reduce((total, argument) => total + argument.length + 1, 0);
		}
		batch.push(file);
		characters += added;
	}
	if (batch.length > 0) batches.push(batch);
	return batches;
}

export type CommandLine = [command: string, args: string[], options: { readonly cwd: string }];

/**
 * The one failure policy for a finished command: `null` means it could not start (or its
 * output could not be written), which exits 1; a nonzero status exits with that status.
 */
function reportCommandOutcome(
	command: string,
	args: string[],
	result: SanitizedCommandResult | null
): void {
	if (result === null) {
		showTitle();
		console.error(
			`${colors.red}Command could not start: ${sanitizeTerminalField(command)}${colors.reset}`
		);
		process.exit(1);
	}

	if (result.status !== 0) {
		showTitle();
		const invocation = sanitizeTerminalField(`${command} ${args.join(' ')}`);
		console.error(`${colors.red}Command failed: ${invocation}${colors.reset}`);
		process.exit(result.status ?? 1);
	}
}

/** Forwards to `output`, with the title of the step before the first line. */
function titled(output: Writable): Writable {
	return new Writable({
		write(chunk: Buffer, _encoding, done) {
			showTitle();
			output.write(chunk, done);
		}
	});
}

export async function runCommand(
	command: string,
	args: string[],
	options?: SanitizedCommandOptions
): Promise<void> {
	const outputs = isBrief()
		? { stdout: titled(process.stdout), stderr: titled(process.stderr) }
		: undefined;
	const result = await runSanitizedCommand(command, args, { ...outputs, ...options }).catch(
		() => null
	);
	reportCommandOutcome(command, args, result);
}

/**
 * Process groups of started commands. A group stays listed after its leader exits, because
 * a descendant can outlive the leader; `finish()` drops only a group that is already empty.
 */
const startedGroups = new Set<number>();

function killStartedGroups(): void {
	for (const pgid of startedGroups) {
		try {
			process.kill(-pgid, 'SIGKILL');
		} catch (error) {
			// ESRCH: the group is gone. EPERM: no permission to signal it. Either way the exit
			// status stays the one the run chose, and the other groups are still signalled.
			const code = (error as NodeJS.ErrnoException).code;
			if (code !== 'ESRCH' && code !== 'EPERM') throw error;
		}
	}
}

/**
 * Start a command now and report it later, at its step: nothing it prints and none of its
 * failure lines appear before `finish()`, which forwards its output and reports its outcome
 * the way `runCommand` does, keeping each stream's order. Its process group is killed when
 * this process exits, so an earlier step's `process.exit` leaves no orphan. POSIX only.
 */
export function startCommand(
	command: string,
	args: string[],
	options: Pick<SanitizedCommandOptions, 'cwd' | 'stdout' | 'stderr' | 'githubActions'> = {}
): { finish(): Promise<void> } {
	if (!process.listeners('exit').includes(killStartedGroups)) {
		process.on('exit', killStartedGroups);
	}
	let release = (): void => {};
	const released = new Promise<void>((resolve) => (release = resolve));
	let group: number | undefined;
	const outcome = runSanitizedCommand(command, args, {
		...options,
		heldUntil: released,
		onProcessGroup: (pgid) => {
			group = pgid;
			startedGroups.add(pgid);
		}
	}).catch(() => null);
	return {
		async finish() {
			release();
			const result = await outcome;
			if (group !== undefined) {
				try {
					process.kill(-group, 0);
				} catch (error) {
					// Only ESRCH shows the group is empty; any other answer keeps it on the kill list.
					if ((error as NodeJS.ErrnoException).code === 'ESRCH') startedGroups.delete(group);
				}
			}
			reportCommandOutcome(command, args, result);
		}
	};
}
