import type { Owner } from '../../.agents/skills/upstream-sync/layout/v3';
import knowledgePolicy from '../../knowledge-policy.config';
import { formatPolicyFinding } from '../knowledge-policy/policy';
import { runKnowledgePolicy } from '../knowledge-policy/repository';
import { sanitizeTerminalField } from '../terminal-output';
import { REPO_ROOT } from './paths';
import { note, printHeader, showTitle } from './report';
import type { CheckRun } from './run';

export function checkKnowledgePlacement<O extends Owner>(run: CheckRun<O>): void {
	const { ledger, mode } = run;
	printHeader(run.step, 'Knowledge placement');
	const policyScope =
		mode === 'staged'
			? ({ kind: 'staged' } as const)
			: mode === 'files'
				? ({ kind: 'files', files: ledger.filesFor('knowledge-placement') } as const)
				: ({ kind: 'full' } as const);
	const result = runKnowledgePolicy({
		root: REPO_ROOT,
		policy: knowledgePolicy,
		scope: policyScope
	});
	if (result.findings.length > 0) showTitle();
	for (const policyFinding of result.findings) {
		const line = sanitizeTerminalField(formatPolicyFinding(policyFinding));
		console[policyFinding.severity === 'error' ? 'error' : 'warn'](`  ${line}`);
	}
	const errors = result.findings.filter((item) => item.severity === 'error').length;
	const warnings = result.findings.length - errors;
	const scopeNote = result.escalatedFromFiles ? ' (files scope escalated to full)' : '';
	note(
		`Scanned ${result.filesEvaluated} knowledge-bearing files${scopeNote}: ` +
			`${errors} error(s), ${warnings} warning(s)`
	);
	// Staged policy evaluation reads every knowledge candidate in the index so links resolve
	// against the final committed tree. That project-wide count cannot earn green for an
	// unrelated named input: a staged binary matched no lint route, while 1,164 Markdown
	// files made `consumedAnything()` return true. In scoped modes only the named knowledge
	// candidates count as consumed work; the broader scan remains visible in the log.
	ledger.ran(
		'knowledge-placement',
		run.scopedMode ? ledger.filesFor('knowledge-placement').length : result.filesEvaluated
	);
	if (errors > 0) process.exit(1);
	note();
}
