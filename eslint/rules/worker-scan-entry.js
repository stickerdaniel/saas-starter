import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SOURCE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../src');
const WORKER_CONSTRUCTORS = new Set(['Worker', 'SharedWorker']);
const WORKER_QUERY = /\?(?:[^#]*&)?(?:shared)?worker(?:[&=#]|$)/;

function absoluteFilename(context) {
	const filename = String(context.filename ?? context.getFilename?.() ?? '');
	return path.isAbsolute(filename)
		? filename
		: path.resolve(String(context.cwd ?? context.getCwd?.() ?? process.cwd()), filename);
}

function constructorName(callee) {
	if (callee.type === 'Identifier') return callee.name;
	if (callee.type !== 'MemberExpression') return null;
	if (!callee.computed && callee.property.type === 'Identifier') return callee.property.name;
	return callee.property.type === 'Literal' ? String(callee.property.value) : null;
}

function staticString(node) {
	if (node?.type === 'Literal' && typeof node.value === 'string') return node.value;
	if (node?.type === 'TemplateLiteral' && node.expressions.length === 0) {
		return node.quasis[0].value.cooked;
	}
	return null;
}

function isImportMetaUrl(node) {
	return (
		node?.type === 'MemberExpression' &&
		node.object.type === 'MetaProperty' &&
		node.object.meta.name === 'import' &&
		node.object.property.name === 'meta' &&
		!node.computed &&
		node.property.type === 'Identifier' &&
		node.property.name === 'url'
	);
}

function scannedWorkerFile(argument, directory) {
	if (argument?.type !== 'NewExpression') return false;
	if (argument.callee.type !== 'Identifier' || argument.callee.name !== 'URL') return false;
	const [specifier, base] = argument.arguments;
	const target = staticString(specifier);
	if (target === null || !isImportMetaUrl(base)) return false;
	if (!target.startsWith('./') && !target.startsWith('../')) return false;
	const file = path.resolve(directory, target);
	const inSource = path.relative(SOURCE_ROOT, file);
	return file.endsWith('.worker.ts') && !inSource.startsWith('..') && !path.isAbsolute(inSource);
}

export default {
	meta: {
		type: 'problem',
		docs: {
			description:
				"Start each Worker from a src/**/*.worker.ts file, the Worker entries of Vite's dependency scan"
		},
		schema: [],
		messages: {
			workerEntry:
				"Start a Worker as `new Worker(new URL('./name.worker.ts', import.meta.url))` with the file under src: Vite's dependency scan reads only src/**/*.worker.ts Workers, and a dependency it misses reloads the dev page.",
			workerQuery:
				"Start a Worker as `new Worker(new URL('./name.worker.ts', import.meta.url))`: Vite's dependency scan does not follow a ?worker import, and a dependency it misses reloads the dev page."
		}
	},
	create(context) {
		const directory = path.dirname(absoluteFilename(context));

		function checkSource(node) {
			const source = staticString(node.source);
			if (source !== null && WORKER_QUERY.test(source)) {
				context.report({ node: node.source, messageId: 'workerQuery' });
			}
		}

		return {
			NewExpression(node) {
				if (!WORKER_CONSTRUCTORS.has(constructorName(node.callee))) return;
				if (!scannedWorkerFile(node.arguments[0], directory)) {
					context.report({ node, messageId: 'workerEntry' });
				}
			},
			ImportDeclaration: checkSource,
			ImportExpression: checkSource,
			ExportNamedDeclaration: checkSource,
			ExportAllDeclaration: checkSource
		};
	}
};
