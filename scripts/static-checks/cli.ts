import { parseArgs } from 'util';
import type { Mode } from './ledger';
import { fail } from './report';

const USAGE =
	'  Flags: --ci, --staged, --scope <lint|knip|types|format|compat>, --files-from <path|->';

export function usesAssertOnlyChecks(ciMode: boolean, mode: Mode): boolean {
	return ciMode || mode === 'staged';
}

export function parseCli() {
	const parsed = (() => {
		try {
			return parseArgs({
				args: Bun.argv,
				options: {
					staged: { type: 'boolean', default: false },
					ci: { type: 'boolean', default: false },
					scope: { type: 'string' },
					'files-from': { type: 'string' }
				},
				// A lenient parser would swallow every typo: `--scop lint` would leak its value into
				// the positionals as a bogus file, and `--CI` would downgrade CI's assert mode into fix
				// mode, where prettier switches from --check to --write and rewrites the source it is
				// supposed to assert on, then reports success. An unrecognized flag is a hard error.
				strict: true,
				allowPositionals: true
			});
		} catch (error) {
			return fail(`Bad arguments: ${(error as Error).message.split('. To specify')[0]}`, USAGE);
		}
	})();

	const { values, positionals } = parsed;
	const stagedOnly = values.staged ?? false;
	const ciMode = values.ci ?? false;
	const scope = values.scope as 'lint' | 'knip' | 'types' | 'format' | 'compat' | undefined;
	const filesFrom = values['files-from'];

	if (scope && !['lint', 'knip', 'types', 'format', 'compat'].includes(scope)) {
		fail(`Invalid --scope value: "${scope}". Use "lint", "knip", "types", "format", or "compat".`);
	}

	// The first two positionals are the bun runtime and the script path
	const rawPositionals = positionals.slice(2);

	if (filesFrom !== undefined && rawPositionals.length > 0) {
		fail('--files-from and explicit file arguments are mutually exclusive.');
	}
	if (stagedOnly && (rawPositionals.length > 0 || filesFrom !== undefined)) {
		fail(
			'--staged cannot be combined with file arguments.',
			'  They select different sets. Positionals used to win silently, so --staged was\n' +
				'  ignored and the auto-fixes were never re-staged.'
		);
	}

	// Mode follows what was asked for, not what survived filtering.
	const mode: Mode =
		filesFrom !== undefined || rawPositionals.length > 0 ? 'files' : stagedOnly ? 'staged' : 'full';

	if (scope === 'compat' && mode !== 'full') {
		fail(
			'--scope compat only supports a full-project run; omit --staged, file arguments, and --files-from.'
		);
	}
	if (scope === 'knip' && mode !== 'full') {
		fail(
			'--scope knip only supports a full-project run; omit --staged, file arguments, and --files-from.',
			'  Knip checks whole projects. A run without --scope selects the projects of named files.'
		);
	}

	// A staged run must end by proving the checked bytes are still the staged bytes, and
	// that closing argument belongs to the lint-and-types path that owns it. Instead of a
	// second exit, the combination is refused, and --staged stays a lint consumer.
	//
	// `--files-from` over the staged names is not a substitute, and the diagnostic must not
	// read as one. It names paths, and every checker then reads the working tree: stage an
	// unformatted file, format only the working copy, and a gate built that way passes while
	// the unformatted blob is what gets committed. This scope is a push gate over paths that
	// exist on disk, and there is no index-exact formatting mode.
	if (scope === 'format' && mode === 'staged') {
		fail(
			'--scope format does not support --staged.',
			'  It formats a full project or a named file list, always as the files are on disk.\n' +
				'  A gate over index bytes belongs to --staged, which the lint scope owns.'
		);
	}

	return { ciMode, scope, mode, rawPositionals, filesFrom };
}
