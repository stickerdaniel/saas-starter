import { appendFileSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { ALCHEMY_CLI, ENTRY_ENV, INFRA_ROOT } from './deploy.ts';
import { isRecord, STATE_READ_ENV } from './probe.ts';
import { STACK_NAME } from './product.ts';
import { NOTE_DASH, parseLogLine } from './rehearsal.ts';

export const SCHEMA_FAILURE = 'Schema validation failed';
const STAGE_PATH = `${STACK_NAME}/prod`;
const FUNCTIONS_PATH = `${STAGE_PATH}/Functions`;
const SETTLED = new Set(['created', 'updated']);
const MARKER = /^run3-marker-\d+-\d+-[0-9a-f]{16}$/;
const FUNCTIONS_FAILED = new RegExp(
	`^fail(?: \\([^)]*\\))? ${NOTE_DASH} CodePushFailed: convex deploy failed with exit code 1\\.(?: \\([^)]*\\))?$`
);

export const CONDITIONS = {
	control: [
		'Direct push exited nonzero',
		'Direct push printed the schema failure',
		'Direct push printed the marker'
	],
	treatment: [
		'Stack deploy exited nonzero',
		'Stack log: Functions failed with convex deploy failed with exit code 1.',
		'Marker absent: stack output',
		'Stack deploy wrote its Alchemy run log',
		'Marker absent: Alchemy run logs',
		'Marker absent: step outputs',
		'Marker absent: step summary'
	],
	provider: [
		'Provider push exited nonzero',
		'Provider push printed the schema failure',
		'Provider push printed the marker'
	],
	'failed-state': ['Marker absent: Alchemy state', 'Functions is updating after the failed deploy'],
	recovery: ['Recovery deploy exited 0', 'Probe passed', 'Functions is no longer updating']
} as const;

type Phase = keyof typeof CONDITIONS;

export interface Verdict {
	readonly name: string;
	readonly passed: boolean;
}

export type Text = string | null;

export interface Run {
	readonly exit: number | null;
	readonly log: Text;
}

export interface RunLog {
	readonly project: boolean;
	readonly text: string;
}

export interface Treatment extends Run {
	readonly runLogs: readonly RunLog[] | null;
	readonly output: Text;
	readonly summary: Text;
}

export interface Recovery {
	readonly deployExit: number | null;
	readonly probeExit: number | null;
	readonly state: Text;
}

export const verdicts = <const Names extends readonly string[]>(
	names: Names,
	results: { readonly [Index in keyof Names]: boolean }
): Verdict[] => names.map((name, index) => ({ name, passed: results[index] === true }));

const found = (text: Text, needle: string) => text !== null && text.includes(needle);
const absent = (text: Text, needle: string) =>
	text !== null && text !== '' && !text.includes(needle);
const exitedNonzero = (exit: number | null) => exit !== null && exit !== 0;

function startedBy(log: RunLog, command: string): boolean {
	try {
		const header: unknown = JSON.parse(log.text.split('\n', 1)[0] ?? '');
		const argv = isRecord(header) && isRecord(header.data) ? header.data.argv : undefined;
		return isRecord(header) && header.kind === 'run' && Array.isArray(argv) && argv[0] === command;
	} catch {
		return false;
	}
}

export const functionsFailed = (log: Text) =>
	log !== null &&
	log.split('\n').some((raw) => {
		const line = parseLogLine(raw);
		return line?.fqn === 'Functions' && FUNCTIONS_FAILED.test(line.text);
	});

export function functionsStatus(state: Text): string | undefined {
	if (state === null) return undefined;
	try {
		const parsed: unknown = JSON.parse(state);
		const entry = isRecord(parsed) ? parsed[FUNCTIONS_PATH] : undefined;
		return isRecord(entry) && typeof entry.status === 'string' ? entry.status : undefined;
	} catch {
		return undefined;
	}
}

const pushControl = (marker: string, run: Run) =>
	[exitedNonzero(run.exit), found(run.log, SCHEMA_FAILURE), found(run.log, marker)] as const;

export const checks = {
	control: (marker: string, run: Run) => verdicts(CONDITIONS.control, pushControl(marker, run)),
	treatment: (marker: string, run: Treatment) =>
		verdicts(CONDITIONS.treatment, [
			exitedNonzero(run.exit),
			functionsFailed(run.log),
			absent(run.log, marker),
			run.runLogs?.some((log) => log.project && startedBy(log, 'deploy')) === true,
			run.runLogs !== null && run.runLogs.every((log) => absent(log.text, marker)),
			absent(run.output, marker),
			absent(run.summary, marker)
		]),
	provider: (marker: string, run: Run) => verdicts(CONDITIONS.provider, pushControl(marker, run)),
	failedState: (marker: string, state: Text) =>
		verdicts(CONDITIONS['failed-state'], [
			absent(state, marker),
			functionsStatus(state) === 'updating'
		]),
	recovery: (recovery: Recovery) =>
		verdicts(CONDITIONS.recovery, [
			recovery.deployExit === 0,
			recovery.probeExit === 0,
			SETTLED.has(functionsStatus(recovery.state) ?? '')
		])
};

export function summary(recorded: readonly Verdict[]): {
	readonly text: string;
	readonly passed: boolean;
} {
	const results = new Map(recorded.map((verdict) => [verdict.name, verdict.passed]));
	const rows = Object.values(CONDITIONS)
		.flat()
		.map((name) => {
			const passed = results.get(name);
			return { name, passed: passed === true, run: passed !== undefined };
		});
	return {
		passed: rows.every((row) => row.passed),
		text: [
			'## Diagnostics rehearsal',
			'',
			'| Condition | Result |',
			'| --- | --- |',
			...rows.map(
				(row) => `| ${row.name} | ${row.passed ? 'PASS' : row.run ? 'FAIL' : 'FAIL (not run)'} |`
			),
			''
		].join('\n')
	};
}

export const readText = (file: string): Text => {
	try {
		return readFileSync(file, 'utf8');
	} catch {
		return null;
	}
};

export const readExit = (file: string) => {
	const text = readText(file)?.trim();
	return text !== undefined && /^\d+$/.test(text) ? Number(text) : null;
};

function readMarker(dir: string): string {
	const marker = readText(path.join(dir, 'marker'));
	if (marker === null || !MARKER.test(marker))
		throw new Error('The marker file is missing or malformed.');
	return marker;
}

export interface RunLogDirs {
	readonly project: string;
	readonly others: readonly string[];
}

export function runLogDirs(env: NodeJS.ProcessEnv): RunLogDirs {
	const project = path.resolve(INFRA_ROOT, env.ALCHEMY_DIR || '.alchemy', 'log');
	const others = [
		path.resolve(INFRA_ROOT, '.alchemy', 'log'),
		path.join(homedir(), '.alchemy', 'logs'),
		...(env.ALCHEMY_HOME ? [path.join(env.ALCHEMY_HOME, 'logs')] : [])
	];
	return { project, others: [...new Set(others)].filter((dir) => dir !== project) };
}

const isMissing = (error: unknown) => isRecord(error) && error.code === 'ENOENT';

function runLogFiles(dir: string, required: boolean): string[] {
	try {
		return readdirSync(dir, { recursive: true, encoding: 'utf8' })
			.filter((name) => name.endsWith('.ndjson'))
			.map((name) => path.join(dir, name));
	} catch (error) {
		if (!required && isMissing(error)) return [];
		throw error;
	}
}

export function readRunLogs(dirs: RunLogDirs): readonly RunLog[] | null {
	try {
		const files = [
			...runLogFiles(dirs.project, true).map((file) => ({ file, project: true })),
			...dirs.others.flatMap((dir) =>
				runLogFiles(dir, false).map((file) => ({ file, project: false }))
			)
		];
		const logs = files.map(({ file, project }) => ({ project, text: readFileSync(file, 'utf8') }));
		return logs.length > 0 && logs.every((log) => log.text !== '') ? logs : null;
	} catch {
		return null;
	}
}

export async function readState(env: NodeJS.ProcessEnv, out: string): Promise<Text> {
	const child = Bun.spawn([...ALCHEMY_CLI, 'state', 'read', '--recursive', STAGE_PATH], {
		cwd: INFRA_ROOT,
		env: { ...env, ...ENTRY_ENV, ...STATE_READ_ENV },
		stdin: 'ignore',
		stdout: 'pipe',
		stderr: 'pipe'
	});
	const [text, errors, code] = await Promise.all([
		new Response(child.stdout).text(),
		new Response(child.stderr).text(),
		child.exited
	]);
	writeFileSync(out, text, { mode: 0o600 });
	writeFileSync(`${out}.err`, errors, { mode: 0o600 });
	if (code !== 0) console.log(`alchemy state read exited with ${code}`);
	return code === 0 ? text : null;
}

const readRun = (dir: string, name: string): Run => ({
	exit: readExit(path.join(dir, `${name}.exit`)),
	log: readText(path.join(dir, `${name}.log`))
});

export function record(dir: string, results: readonly Verdict[]): boolean {
	for (const { name, passed } of results) console.log(`${passed ? 'PASS' : 'FAIL'}  ${name}`);
	appendFileSync(
		path.join(dir, 'verdicts.jsonl'),
		results.map((result) => `${JSON.stringify(result)}\n`).join(''),
		{ mode: 0o600 }
	);
	return results.every((result) => result.passed);
}

const isPhase = (name: string): name is Phase => Object.hasOwn(CONDITIONS, name);

async function phase(
	name: Phase,
	dir: string,
	env: NodeJS.ProcessEnv
): Promise<readonly Verdict[]> {
	switch (name) {
		case 'control':
			return checks.control(readMarker(dir), readRun(dir, 'control'));
		case 'treatment':
			return checks.treatment(readMarker(dir), {
				...readRun(dir, 'treatment'),
				runLogs: readRunLogs(runLogDirs(env)),
				output: env.GITHUB_OUTPUT ? readText(env.GITHUB_OUTPUT) : null,
				summary: env.GITHUB_STEP_SUMMARY ? readText(env.GITHUB_STEP_SUMMARY) : null
			});
		case 'provider':
			return checks.provider(readMarker(dir), readRun(dir, 'provider'));
		case 'failed-state': {
			const state = await readState(env, path.join(dir, 'failed-state.json'));
			console.log(`Functions: ${functionsStatus(state) ?? 'unreadable'}`);
			return checks.failedState(readMarker(dir), state);
		}
		case 'recovery': {
			const state = await readState(env, path.join(dir, 'recovered-state.json'));
			console.log(`Functions: ${functionsStatus(state) ?? 'unreadable'}`);
			return checks.recovery({
				deployExit: readExit(path.join(dir, 'recovery.exit')),
				probeExit: readExit(path.join(dir, 'probe.exit')),
				state
			});
		}
	}
}

async function main(args: readonly string[], env: NodeJS.ProcessEnv): Promise<number> {
	const { positionals, values } = parseArgs({
		args: [...args],
		options: { dir: { type: 'string' } },
		strict: true,
		allowPositionals: true
	});
	const dir = values.dir;
	if (!dir) throw new Error('--dir is required.');
	const command = positionals[0] ?? '';
	if (command === 'pair') {
		const status = functionsStatus(await readState(env, path.join(dir, 'pair-state.json')));
		console.log(`Functions: ${status ?? 'unreadable'}`);
		if (!SETTLED.has(status ?? ''))
			throw new Error(`${FUNCTIONS_PATH} must be created or updated before the rehearsal.`);
		return 0;
	}
	if (command === 'summary') {
		const recorded = (readText(path.join(dir, 'verdicts.jsonl')) ?? '')
			.split('\n')
			.filter((line) => line !== '')
			.map((line) => JSON.parse(line) as Verdict);
		const { text, passed } = summary(recorded);
		console.log(text);
		if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, `${text}\n`);
		return passed ? 0 : 1;
	}
	if (!isPhase(command))
		throw new Error(`Pass one of pair, ${Object.keys(CONDITIONS).join(', ')} and summary.`);
	return record(dir, await phase(command, dir, env)) ? 0 : 1;
}

if (import.meta.main) {
	process.exitCode = await main(process.argv.slice(2), process.env).catch((error: unknown) => {
		console.error(error instanceof Error ? error.message : String(error));
		return 1;
	});
}
