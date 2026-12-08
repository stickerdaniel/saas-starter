// @vitest-environment node
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ESLint } from 'eslint';
import { describe, expect, it } from 'vitest';
import { withoutTypeInformation } from '../without-type-information';

const repoRoot = path.resolve(fileURLToPath(new URL('../..', import.meta.url)));
const eslint = new ESLint({ cwd: repoRoot, overrideConfig: withoutTypeInformation });
const backendEslint = new ESLint({
	cwd: path.join(repoRoot, 'packages/backend'),
	overrideConfig: withoutTypeInformation
});
const ruleId = 'local/convex-module-path';

async function moduleErrors(filePath: string, linter = eslint) {
	const [result] = await linter.lintText('export const value = 1;\n', { filePath });
	expect(result.fatalErrorCount).toBe(0);
	return result.messages
		.filter((message) => message.ruleId === ruleId)
		.map((message) => message.messageId);
}

describe('local/convex-module-path', () => {
	it.each([
		['a dollar sign in the module name', 'packages/backend/convex/$module.ts', 'invalidChar'],
		['a hyphen in a directory', 'packages/backend/convex/ai-chat/messages.ts', 'invalidChar'],
		[
			'a directory without a letter or digit',
			'packages/backend/convex/__/valid.ts',
			'noAlphanumeric'
		]
	])('reports %s', async (_case, filePath, messageId) => {
		expect(await moduleErrors(filePath)).toEqual([messageId]);
	});

	it.each([
		['a nested module', 'packages/backend/convex/valid/nested.ts'],
		['a module with underscores and periods', 'packages/backend/convex/ai_chat/v2.messages.ts'],
		['a module outside the Convex directory', 'packages/backend/confect/ai-chat.ts']
	])('accepts %s', async (_case, filePath) => {
		expect(await moduleErrors(filePath)).toEqual([]);
	});

	it('reports a module path when ESLint runs from the backend directory', async () => {
		const filePath = path.join(repoRoot, 'packages/backend/convex/$module.ts');
		expect(await moduleErrors(filePath, backendEslint)).toEqual(['invalidChar']);
	});
});
