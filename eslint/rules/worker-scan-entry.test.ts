// @vitest-environment node
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ESLint } from 'eslint';
import { describe, expect, it } from 'vitest';
import { withoutTypeInformation } from '../without-type-information';

const repoRoot = path.resolve(fileURLToPath(new URL('../..', import.meta.url)));
const eslint = new ESLint({ cwd: repoRoot, overrideConfig: withoutTypeInformation });
const ruleId = 'local/worker-scan-entry';
const starter = 'apps/web/src/lib/media/process-image.ts';
const scanned =
	"new Worker(new URL('./process-image.worker.ts', import.meta.url), { type: 'module' });";

async function workerLines(script: string, filePath = starter) {
	const source = filePath.endsWith('.svelte')
		? `<script lang="ts">\n${script}\n</script>\n`
		: script;
	const [result] = await eslint.lintText(source, { filePath });
	expect(result.fatalErrorCount).toBe(0);
	return result.messages
		.filter((message) => message.ruleId === ruleId)
		.map((message) => message.line);
}

describe('local/worker-scan-entry', () => {
	it.each([
		[
			'a file without the .worker.ts suffix',
			"new Worker(new URL('./process-image-worker.ts', import.meta.url));"
		],
		['a URL from a variable', 'new Worker(workerUrl);'],
		['a string path', "new Worker('/src/lib/media/process-image.worker.ts');"],
		[
			'a URL against another base',
			"new Worker(new URL('./process-image.worker.ts', location.href));"
		],
		[
			'a Worker file outside src',
			"new Worker(new URL('../../../scripts/a.worker.ts', import.meta.url));"
		],
		[
			'a qualified constructor',
			"new window.Worker(new URL('./process-image.js', import.meta.url));"
		],
		['a computed constructor', "new globalThis['SharedWorker'](workerUrl);"],
		['a static ?worker import', "import ImageWorker from './process-image.worker.ts?worker';"],
		['a ?sharedworker import', "import Shared from './a.worker.ts?sharedworker';"],
		['a ?worker query with options', "import Inline from './a.worker.ts?worker&inline';"],
		['a dynamic ?worker import', "void import('./a.worker.ts?worker');"],
		['a ?worker re-export', "export { default } from './a.worker.ts?worker';"],
		['a glob with a ?worker query', "import.meta.glob('./processors/*.ts', { query: '?worker' });"],
		[
			'a glob with a worker query object',
			"import.meta.glob('./a/*.ts', { query: { sharedworker: '' } });"
		],
		['a glob with a computed query', "import.meta.glob('./a/*.ts', { query: workerQuery });"],
		['a glob with the as option', "import.meta.glob('./a/*.ts', { as: 'worker' });"],
		['a glob with a computed query key', "import.meta.glob('./a/*.ts', { ['query']: '?worker' });"],
		['a glob with a spread query', "import.meta.glob('./a/*.ts', { ...{ query: '?worker' } });"],
		[
			'a glob whose last query is a worker',
			"import.meta.glob('./a/*.ts', { query: '?raw', query: '?worker' });"
		]
	])('reports %s', async (_name, script) => {
		expect(await workerLines(script)).toEqual([1]);
	});

	it.each([
		['a JavaScript module', 'apps/web/src/lib/media/worker-start.js'],
		['a Svelte component', 'apps/web/src/lib/components/customer-support/feedback-button.svelte'],
		['a browser test fixture', 'packages/ui/src/components/ui/test-fixtures/worker-fixture.svelte'],
		['a test file', 'apps/web/src/lib/media/process-image.test.ts'],
		['a Convex runtime file', 'packages/backend/convex/worker-start.ts']
	])('reports in %s', async (_name, filePath) => {
		expect(await workerLines('new Worker(workerUrl);', filePath)).toHaveLength(1);
	});

	it.each([
		['the scanned Worker form', scanned],
		['a qualified scanned Worker', scanned.replace('new Worker', 'new window.Worker')],
		[
			'a template literal path',
			'new SharedWorker(new URL(`./process-image.worker.ts`, import.meta.url));'
		],
		['another query', "import text from './notes.md?raw';"],
		[
			'a glob with another query',
			"import.meta.glob('./notes/*.md', { query: '?raw', import: 'default' });"
		],
		[
			'a glob with a spread raw query object',
			"import.meta.glob('./notes/*.md', { query: { ...{ raw: '' } }, import: 'default' });"
		],
		[
			'a glob with a computed raw query key',
			"import.meta.glob('./notes/*.md', { query: { ['raw']: '' } });"
		],
		['a glob with the as option for raw text', "import.meta.glob('./notes/*.md', { as: 'raw' });"],
		[
			'a glob with a worker query overridden',
			"import.meta.glob('./a/*.ts', { query: '?worker', query: '?url' });"
		],
		['a namespace Worker', "new threads.Worker(new URL('./task.js', import.meta.url));"],
		[
			'an imported Worker',
			"import { Worker } from 'node:worker_threads';\nnew Worker(new URL('./task.js', import.meta.url));"
		],
		['an unrelated constructor', 'new WorkerPool(workerUrl);']
	])('allows %s', async (_name, script) => {
		expect(await workerLines(script)).toEqual([]);
	});
});
