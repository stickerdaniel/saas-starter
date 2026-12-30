import type { Owner } from '../../.agents/skills/upstream-sync/layout/v3';
import type { parseCli } from './cli';
import { resolveCommand, type CheckLayout, type LayoutCommand } from './layout';
import type { Ledger, Mode } from './ledger';
import type { CommandLine } from './process';
import { note, printHeader, statusOfStep } from './report';
import type { Routed } from './routes';

/** One checker run: what the caller asked for, and the state its steps share. */
export interface CheckRun<O extends Owner> {
	readonly layout: CheckLayout<O>;
	readonly routed: Routed;
	readonly ledger: Ledger;
	readonly mode: Mode;
	readonly scope: ReturnType<typeof parseCli>['scope'];
	readonly scopeLabel: string;
	readonly ciMode: boolean;
	/** Named files or the index decide what file-scoped checks read. */
	readonly scopedMode: boolean;
	/** Formatting and ESLint check without writing fixes. */
	readonly assertMode: boolean;
	readonly atRoot: { readonly cwd: string };
	readonly creatorState: 'present' | 'absent' | undefined;
	/** The inputs the ledger accounts for. */
	readonly ledgerInputs: readonly string[];
	/** Every existing repository path of a full run, and none otherwise. */
	readonly fullExistingPaths: string[];
	/** The ledger inputs Prettier reported a parser for. */
	readonly formattable: readonly string[];
	/** The number the next step header prints. */
	step: number;
}

/** Runs one numbered step. The run goes on after a failed one, and `finish` ends it red. */
export async function runStep<O extends Owner>(
	run: CheckRun<O>,
	title: string,
	body: () => void | Promise<void>
): Promise<void> {
	printHeader(run.step++, title);
	const status = await statusOfStep(body);
	if (status !== 0) run.ledger.failed(title, status);
	note('\n');
}

export function commandLine<O extends Owner>(
	layout: CheckLayout<O>,
	line: LayoutCommand<O>
): CommandLine {
	const { cwd, args } = resolveCommand(layout, line);
	return ['bun', [...args], { cwd }];
}
