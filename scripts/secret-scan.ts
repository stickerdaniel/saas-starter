/**
 * Refuses credentials in staged changes or in a range of commits.
 *
 * Usage:
 *   bun scripts/secret-scan.ts --staged        The changes of the next commit
 *   bun scripts/secret-scan.ts <base> <head>   Every commit in base..head with its message, or the
 *                                              whole history of head when the clone has no <base>
 *
 * The pre-commit hook runs this file in worktrees without node_modules, so it imports built-in
 * modules only.
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import releases from './secret-scan.releases.json';

const REPOSITORY = 'betterleaks/betterleaks';

/** Renovate updates the file, see `customManagers` in renovate.json. */
const RELEASES: Readonly<Partial<Record<string, { tag: string; sha256: string }>>> = releases;

const CONFIG_FILE = join(import.meta.dirname, 'secret-scan.toml');
const IGNORE_FILE = '.betterleaksignore';
const DOWNLOAD_ATTEMPTS = 3;
const FINDINGS = 1;

const PATCH = [
	'-U0',
	'--text',
	'--no-color',
	'--no-ext-diff',
	'--no-textconv',
	'--src-prefix=a/',
	'--dst-prefix=b/'
];

class Refusal extends Error {}

async function download(url: string): Promise<Uint8Array> {
	for (let attempt = 1; ; attempt += 1) {
		try {
			const response = await fetch(url, { signal: AbortSignal.timeout(120_000) });
			if (!response.ok) throw new Error(`HTTP ${response.status}`);
			return new Uint8Array(await response.arrayBuffer());
		} catch (error) {
			if (attempt === DOWNLOAD_ATTEMPTS)
				throw new Refusal(
					`Could not download ${url}: ${error instanceof Error ? error.message : String(error)}. Check the network, then run the same command again.`
				);
			await Bun.sleep(attempt * 1000);
		}
	}
}

async function scanner(): Promise<string> {
	const windows = process.platform === 'win32';
	const target = `${windows ? 'windows' : process.platform}_${process.arch}`;
	const release = RELEASES[target];
	if (!release) throw new Refusal(`${REPOSITORY} has no release for ${target}.`);
	const directory = join(homedir(), '.cache', 'betterleaks', release.sha256);
	const executable = windows ? 'betterleaks.exe' : 'betterleaks';
	const installed = join(directory, executable);
	if (existsSync(installed)) return installed;

	const archive = `betterleaks_${release.tag.slice(1)}_${target}.${windows ? 'zip' : 'tar.gz'}`;
	const url = `https://github.com/${REPOSITORY}/releases/download/${release.tag}/${archive}`;
	console.error(`Secret scan: downloading ${archive} once.`);
	const bytes = await download(url);
	const actual = createHash('sha256').update(bytes).digest('hex');
	if (actual !== release.sha256)
		throw new Refusal(`${url} has the SHA-256 ${actual}, expected ${release.sha256}.`);

	mkdirSync(dirname(directory), { recursive: true });
	const staging = mkdtempSync(`${directory}-`);
	try {
		writeFileSync(join(staging, archive), bytes);
		// Git for Windows puts a GNU tar first on PATH, and only the system's tar reads zip files.
		const tar = windows
			? join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe')
			: 'tar';
		const unpacked = spawnSync(tar, ['-xf', archive, executable], {
			cwd: staging,
			encoding: 'utf8'
		});
		if (unpacked.status !== 0)
			throw new Refusal(
				`Could not unpack ${archive}: ${unpacked.stderr || unpacked.error?.message}`
			);
		mkdirSync(directory, { recursive: true });
		renameSync(join(staging, executable), installed);
	} finally {
		rmSync(staging, { recursive: true, force: true });
	}
	return installed;
}

function git(...args: string[]) {
	return spawnSync('git', args, { encoding: 'utf8' });
}

function commitRange(base: string, head: string): string {
	const known = git('rev-parse', '--verify', '--quiet', `${base}^{commit}`).status === 0;
	const range = known ? `${base}..${head}` : head;
	const counted = git('rev-list', '--count', range, '--');
	if (counted.status !== 0) throw new Refusal(`git cannot read ${range}: ${counted.stderr.trim()}`);
	const count = Number(counted.stdout);
	if (!(count > 0)) throw new Refusal(`${range} contains no commit to scan.`);
	console.error(`Secret scan: ${count} commit(s) in ${range}.`);
	return range;
}

async function scan(
	place: string,
	text: readonly string[],
	options: readonly string[] = []
): Promise<void> {
	const command = [
		await scanner(),
		'stdin',
		...options,
		`--config=${CONFIG_FILE}`,
		'--redact',
		'--no-banner',
		'--no-allow-signatures',
		'--disable-rule=generic-password',
		'--log-level=warn'
	];
	if (existsSync(IGNORE_FILE)) command.push(`--ignore-file=${IGNORE_FILE}`);
	// BETTERLEAKS_VALIDATE would send each finding to its provider, and others replace the rules.
	const env = Object.fromEntries(
		Object.entries(process.env).filter(([name]) => !name.toUpperCase().startsWith('BETTERLEAKS_'))
	);
	const source = Bun.spawn(['git', ...text], { stdout: 'pipe', stderr: 'inherit' });
	const scanning = Bun.spawn(command, { stdin: source.stdout, stdout: 2, stderr: 'inherit', env });
	const [read, scanned] = await Promise.all([source.exited, scanning.exited]);
	if (scanned === FINDINGS)
		throw new Refusal(
			[
				`The scanner reported the lines above in ${place}, or could not finish.`,
				'  A real credential: remove it, and replace it at its provider if it was ever pushed.',
				'  An invented value: build it at run time, for example from two joined strings.'
			].join('\n')
		);
	if (scanned !== 0) throw new Refusal(`The scanner ended with exit code ${scanned}.`);
	if (read !== 0) throw new Refusal(`git ${text[0]} ended with exit code ${read}.`);
}

/**
 * Everything the merged branch added is staged too, and its own commits were scanned already.
 * Like --remerge-diff, this compares a merge with the one Git makes on its own.
 */
function stagedPatch(): string[] {
	const patch = ['diff', '--cached', ...PATCH];
	if (git('rev-parse', '--verify', '--quiet', 'MERGE_HEAD').status !== 0) return patch;
	const merge = git('merge-tree', '--write-tree', 'HEAD', 'MERGE_HEAD');
	const [tree] = merge.stdout.split('\n');
	return tree && (merge.status === 0 || merge.status === 1) ? [...patch, tree] : patch;
}

const scanPatch = (patch: readonly string[]) => scan('the changes', patch, ['--git-diff']);

async function main(args: readonly string[]): Promise<void> {
	const [base, head] = args;
	if (args.length === 1 && base === '--staged') return scanPatch(stagedPatch());
	if (args.length !== 2 || !base || !head)
		throw new Refusal('Usage: bun scripts/secret-scan.ts --staged | <base> <head>');
	const range = commitRange(base, head);
	// The patch scan prints the subject of a commit, so a credential there has to stop the run first.
	await scan('the commit messages', ['log', '--format=%B', range, '--']);
	await scanPatch([
		'log',
		'-p',
		'--remerge-diff',
		'--format=medium',
		'--no-abbrev-commit',
		...PATCH,
		range,
		'--'
	]);
}

try {
	await main(process.argv.slice(2));
	console.error('Secret scan: no credential found.');
} catch (error) {
	console.error(`Secret scan failed: ${error instanceof Error ? error.message : String(error)}`);
	process.exit(1);
}
