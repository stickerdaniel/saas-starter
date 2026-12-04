import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SOURCE_ROOT = path.resolve(
	path.dirname(fileURLToPath(import.meta.url)),
	'../../apps/web/src'
);
const WORKER_CONSTRUCTORS = new Set(['Worker', 'SharedWorker']);
const WORKER_QUERY = /\?(?:[^#]*&)?(?:shared)?worker(?:[&=#]|$)/;

function absoluteFilename(context) {
	const filename = String(context.filename ?? context.getFilename?.() ?? '');
	return path.isAbsolute(filename)
		? filename
		: path.resolve(String(context.cwd ?? context.getCwd?.() ?? process.cwd()), filename);
}

const GLOBAL_RECEIVERS = new Set(['window', 'globalThis', 'self']);

function isLocallyBound(identifier, scope) {
	for (let current = scope; current; current = current.upper) {
		const variable = current.set.get(identifier.name);
		if (variable) return variable.defs.length > 0;
	}
	return false;
}

function globalConstructorName(callee, scope) {
	if (callee.type === 'Identifier') return isLocallyBound(callee, scope) ? null : callee.name;
	if (callee.type !== 'MemberExpression' || callee.object.type !== 'Identifier') return null;
	if (!GLOBAL_RECEIVERS.has(callee.object.name) || isLocallyBound(callee.object, scope))
		return null;
	if (!callee.computed && callee.property.type === 'Identifier') return callee.property.name;
	return callee.property.type === 'Literal' ? String(callee.property.value) : null;
}

function isImportMetaGlob(callee) {
	return (
		callee.type === 'MemberExpression' &&
		callee.object.type === 'MetaProperty' &&
		callee.object.meta.name === 'import' &&
		callee.object.property.name === 'meta' &&
		!callee.computed &&
		callee.property.type === 'Identifier' &&
		callee.property.name === 'glob'
	);
}

const UNKNOWN = Symbol('unknown');

function propertyKey(property) {
	if (!property.computed && property.key.type === 'Identifier') return property.key.name;
	if (property.key.type === 'Literal') return String(property.key.value);
	const text = staticString(property.key);
	return text ?? UNKNOWN;
}

function staticValue(node) {
	const text = staticString(node);
	if (text !== null) return text;
	if (node?.type === 'Literal') return node.value;
	if (node?.type !== 'ObjectExpression') return UNKNOWN;
	const entries = new Map();
	for (const property of node.properties) {
		if (property.type === 'SpreadElement') {
			const spread = staticValue(property.argument);
			if (!(spread instanceof Map)) return UNKNOWN;
			for (const [key, value] of spread) entries.set(key, value);
			continue;
		}
		const key = propertyKey(property);
		if (key === UNKNOWN) return UNKNOWN;
		entries.set(key, staticValue(property.value));
	}
	return entries;
}

function globQueryNamesWorker(optionsNode) {
	if (optionsNode === undefined) return false;
	const options = staticValue(optionsNode);
	if (!(options instanceof Map)) return true;
	const query = options.has('query') ? options.get('query') : options.get('as');
	if (query === undefined) return false;
	if (typeof query === 'string') {
		return WORKER_QUERY.test(query.startsWith('?') ? query : `?${query}`);
	}
	if (!(query instanceof Map)) return true;
	return [...query.keys()].some((key) => /^(?:shared)?worker$/.test(key));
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
				"Start a Worker as `new Worker(new URL('./name.worker.ts', import.meta.url))`: Vite's dependency scan does not follow a ?worker import or an import.meta.glob with a worker query, and a dependency it misses reloads the dev page."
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
				const scope = context.sourceCode.getScope(node);
				if (!WORKER_CONSTRUCTORS.has(globalConstructorName(node.callee, scope))) return;
				if (!scannedWorkerFile(node.arguments[0], directory)) {
					context.report({ node, messageId: 'workerEntry' });
				}
			},
			CallExpression(node) {
				if (isImportMetaGlob(node.callee) && globQueryNamesWorker(node.arguments[1])) {
					context.report({ node, messageId: 'workerQuery' });
				}
			},
			ImportDeclaration: checkSource,
			ImportExpression: checkSource,
			ExportNamedDeclaration: checkSource,
			ExportAllDeclaration: checkSource
		};
	}
};
