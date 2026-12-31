import { isIgnoredPath } from './paths';
import { colors, fail, isBrief, RULE, stop } from './report';
import { CHECK_IDS, TYPE_CHECKS, type CheckId, type Routes } from './routes';

/** Source extensions a TypeScript program can read, plus Svelte components. */
const TYPE_SOURCE = /\.(?:[cm]?[jt]sx?|svelte)$/;

export const NOT_INSTALLED = 'not installed';

export type Mode = 'files' | 'staged' | 'full';

type Outcome =
	| { kind: 'ran'; files: number | 'project' }
	| { kind: 'skipped'; reason: string; suppressed: boolean };

/**
 * What the run actually did. The success banner is printed from this, so "All checks
 * passed!" is never a claim with nothing behind it.
 *
 * `suppressed` separates "this check had files but was switched off" (--scope, or
 * misspell not installed) from "this check had no files". Only the second counts
 * against a zero-work run. Conflating them would red-flag a legitimate `--scope types`
 * run on a docs-only list, and a gate that cries wolf gets bypassed.
 */
export class Ledger {
	readonly named: number;
	readonly files: string[];
	readonly ignored: string[];
	private readonly touched: string[];
	private readonly formattable: Set<string>;
	private readonly outcomes = new Map<string, Outcome>();
	private readonly honestNoWork: string[] = [];
	readonly failures: Array<{ readonly title: string; readonly status: number }> = [];

	constructor(
		readonly mode: Mode,
		private readonly routes: Routes,
		inputs: string[],
		/** The inputs Prettier reported a parser for. See prettierFormattableFiles(). */
		formattable: string[] = [],
		/** Paths the change removed from the final index: deletions and rename sources. */
		removed: string[] = []
	) {
		this.named = inputs.length;
		this.ignored = inputs.filter(isIgnoredPath);
		this.files = inputs.filter((f) => !this.ignored.includes(f));
		this.touched = [...new Set([...this.files, ...removed.filter((f) => !isIgnoredPath(f))])];
		this.formattable = new Set(formattable);
	}

	/**
	 * File-scoped checks read what survives. The type checks are project-driven: routed paths
	 * decide only whether they start, and then they check the whole project. Gated on
	 * surviving files, `git rm` of an imported module, the change most likely to break the
	 * project typecheck, could never start one, and neither could a rename to a non-source name.
	 */
	filesFor(id: CheckId): string[] {
		if (id === 'prettier') return this.files.filter((file) => this.formattable.has(file));
		const typeCheck = (TYPE_CHECKS as readonly CheckId[]).includes(id);
		return (typeCheck ? this.touched : this.files).filter(this.routes[id]);
	}

	/** The files, removed ones included, that a type check reads. They select its projects. */
	typeFiles(): string[] {
		return this.touched.filter((file) => TYPE_CHECKS.some((check) => this.routes[check](file)));
	}

	/**
	 * Surviving named source files, whether or not a type route claims them. A route decides
	 * only whether a project check starts, so asking it first would let `src/probe.mts` beside
	 * a routed file pass without any project reading it; filesOutsideTypeProjects() decides.
	 */
	typeSources(): string[] {
		return this.files.filter((file) => TYPE_SOURCE.test(file));
	}

	ran(id: string, files: number | 'project' = 'project'): void {
		this.outcomes.set(id, { kind: 'ran', files });
	}

	failed(title: string, status: number): void {
		this.failures.push({ title, status });
	}

	skipped(id: string, reason: string, suppressed = false): void {
		this.outcomes.set(id, { kind: 'skipped', reason, suppressed });
	}

	/**
	 * Records a reason this run legitimately had nothing to do.
	 *
	 * The zero-work invariant asks whether a check could have run over the named files. A
	 * `--scope format` run over files Prettier does not format is the caller's answer, not a
	 * hole in the gate. A deletion-only staged change is the other legal zero: no deleted
	 * bytes exist in the final index to check, while the final-index knowledge scan still
	 * verifies that removing their paths broke no links. Nothing else may call this.
	 */
	noWork(reason: string): void {
		this.honestNoWork.push(reason);
	}

	/**
	 * Whether a file-scoped check consumed the caller's files. The always-on project checks
	 * (oxlint, build-emails, Autumn config) are not counted: they run whatever you pass, so
	 * they can never earn green on the caller's behalf, and counting them would let a
	 * zero-file run scroll plausible output past everyone.
	 */
	private consumedAnything(): boolean {
		return CHECK_IDS.some((id) => {
			const outcome = this.outcomes.get(id);
			return outcome?.kind === 'ran' && outcome.files !== 0;
		});
	}

	private suppressedWork(): boolean {
		return [...this.outcomes.values()].some((o) => o.kind === 'skipped' && o.suppressed);
	}

	/** The invariant: name files, and the run may only be green if it can point at work it did on them. */
	assertWorkPerformed(scopeLabel: string): void {
		if (this.mode === 'full') {
			// The full-project form of the same failure: a broken project glob would print
			// "Scanned 0 files" with no banned patterns found and go green.
			for (const [id, outcome] of this.outcomes) {
				if (outcome.kind === 'ran' && outcome.files === 0) {
					fail(`Full-project run: "${id}" matched 0 files — its project glob is broken.`);
				}
			}
			return;
		}

		if (this.consumedAnything()) return;

		// Zero work on the named files. A few reasons are honest; anything else is the bug.
		const honest: string[] = [...this.honestNoWork];
		if (this.named > 0 && this.ignored.length === this.named) {
			honest.push(`all ${this.named} input(s) are excluded by CONFIG.ignorePaths`);
		}
		if (this.suppressedWork()) {
			honest.push(`every check covering them is switched off (scope: ${scopeLabel})`);
		}

		if (honest.length === 0) {
			fail(
				`${this.named} file(s) named, and no check ran over any of them.`,
				`  No check in the active scope (${scopeLabel}) is responsible for them, so nothing\n` +
					'  was verified.\n' +
					'  A run that checks nothing must not report success.'
			);
		}

		console.log(`${colors.yellow}NO WORK: ${honest.join('; ')}.${colors.reset}`);
	}

	/** Names each check that covers a file of this run but could not start on this machine. */
	unavailable(): void {
		for (const [id, outcome] of this.outcomes) {
			if (outcome.kind === 'skipped' && outcome.suppressed && outcome.reason === NOT_INSTALLED) {
				console.log(`${colors.yellow}Skipped ${id}: ${outcome.reason}${colors.reset}`);
			}
		}
	}

	summary(): void {
		for (const [id, outcome] of this.outcomes) {
			const detail =
				outcome.kind === 'skipped'
					? `${colors.yellow}skipped — ${outcome.reason}${colors.reset}`
					: outcome.files === 'project'
						? 'whole project'
						: `${outcome.files} file(s)`;
			console.log(`  ${id.padEnd(16)} ${detail}`);
		}
		if (this.ignored.length > 0) {
			console.log(
				`  ${'(ignored)'.padEnd(16)} ${this.ignored.length} input(s) — CONFIG.ignorePaths`
			);
		}
	}
}

/**
 * The only path to a zero exit code. A run with failed steps ends with the status of the first
 * and names them all; a brief run printed the title of each already.
 */
export function finish(ledger: Ledger, scopeLabel: string): void {
	const [first] = ledger.failures;
	if (first) {
		if (!isBrief()) {
			const titles = ledger.failures.map(({ title }) => title).join(', ');
			console.error(`${RULE}\n${colors.red}Failed: ${titles}${colors.reset}`);
		}
		stop(first.status);
	}
	ledger.assertWorkPerformed(scopeLabel);
	if (isBrief()) {
		console.log(
			`${colors.green}All checks passed!${colors.reset} ${ledger.named} staged file(s) (${scopeLabel})`
		);
		ledger.unavailable();
	} else {
		console.log(RULE);
		console.log(`${colors.green}All checks passed!${colors.reset}`);
		ledger.summary();
		console.log(RULE);
	}
	process.exitCode = 0;
}
