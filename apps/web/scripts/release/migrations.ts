import { convexRunFailure, runIdempotentFunction } from './convex-run';
import {
	checkAborted,
	commandError,
	createDeploymentExecution,
	DeploymentError,
	type DeploymentExecution
} from './execution';
import { convexCli, onTarget, type ConvexTarget } from './target';
import { stripAnsi } from './utils';

interface Migration {
	readonly module: string;
	readonly label: string;
	readonly done: string;
}

const AI_CHAT_HISTORY: Migration = {
	module: 'aiChat/activityMigration',
	label: 'AI history migration',
	done: 'AI history activity migration complete'
};

const ORGANIZATIONS: Migration = {
	module: 'organizations/provisioningMigration',
	label: 'Organization provisioning migration',
	done: 'Organization provisioning migration complete'
};

const VISITOR_SESSIONS: Migration = {
	module: 'visitors/sessionDataMigration',
	label: 'Visitor session migration',
	done: 'Visitor session migration complete'
};

const SUPPORT_SEARCH_TEXT: Migration = {
	module: 'support/searchTextMigration',
	label: 'Support search text migration',
	done: 'Support search text migration complete'
};

async function prepareMigration(
	migration: Migration,
	target: ConvexTarget,
	execution: DeploymentExecution
): Promise<void> {
	const { selector } = convexCli(target);
	const run = onTarget(execution, target);
	for (let attempt = 0; attempt < 40; attempt++) {
		checkAborted(execution.signal);
		const result = await runIdempotentFunction(run, migration.label, {
			command: 'bunx',
			args: [
				'convex',
				'run',
				...selector,
				`${migration.module}:${attempt === 0 ? 'start' : 'status'}`
			],
			output: 'capture'
		});
		if (!result.ok)
			throw commandError(
				`${migration.label} preflight failed. ${convexRunFailure(result).reason}`,
				result
			);
		let progress: { version?: number; status?: string; processed?: number } | null;
		try {
			progress = JSON.parse(stripAnsi(result.stdout));
		} catch {
			throw new DeploymentError(
				'configuration',
				`${migration.label} returned unreadable progress.`
			);
		}
		if (
			progress?.version !== 1 ||
			!['running', 'complete'].includes(progress.status ?? '') ||
			typeof progress.processed !== 'number' ||
			!Number.isInteger(progress.processed) ||
			progress.processed < 0
		) {
			throw new DeploymentError(
				'configuration',
				`${migration.label} returned incompatible progress.`
			);
		}
		if (progress.status === 'complete') {
			console.log(`${migration.done} (${progress.processed} rows)`);
			return;
		}
		await new Promise((resolve) => setTimeout(resolve, 1000));
	}
	throw new DeploymentError(
		'configuration',
		`${migration.label} has not completed; retry this deployment after it finishes.`
	);
}

export const prepareAiChatHistory = (
	target: ConvexTarget,
	execution = createDeploymentExecution()
) => prepareMigration(AI_CHAT_HISTORY, target, execution);

export const prepareOrganizations = (
	target: ConvexTarget,
	execution = createDeploymentExecution()
) => prepareMigration(ORGANIZATIONS, target, execution);

export const prepareVisitorSessions = (
	target: ConvexTarget,
	execution = createDeploymentExecution()
) => prepareMigration(VISITOR_SESSIONS, target, execution);

export const prepareSupportSearchText = (
	target: ConvexTarget,
	execution = createDeploymentExecution()
) => prepareMigration(SUPPORT_SEARCH_TEXT, target, execution);
