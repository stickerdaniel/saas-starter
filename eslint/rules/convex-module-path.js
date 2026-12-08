import path from 'node:path';

const CONVEX_ROOT = 'packages/backend/convex/';
const ALLOWED = /^[A-Za-z0-9_.]+$/;
const ALPHANUMERIC = /[A-Za-z0-9]/;

export default {
	meta: {
		type: 'problem',
		docs: {
			description:
				'Name each path component of a Convex module with letters, digits, underscores and periods, including one letter or digit'
		},
		schema: [],
		messages: {
			invalidChar:
				'Convex refuses to deploy the module path component `{{component}}`. A component holds only letters, digits, underscores and periods, so rename the Confect group that generates it.',
			noAlphanumeric:
				'Convex refuses to deploy the module path component `{{component}}`. A component needs at least one letter or digit, so rename the Confect group that generates it.'
		}
	},
	create(context) {
		const relative = path
			.relative(context.cwd, path.resolve(context.cwd, context.filename))
			.split(path.sep)
			.join('/');
		if (!relative.startsWith(CONVEX_ROOT)) return {};
		const invalid = relative
			.slice(CONVEX_ROOT.length)
			.split('/')
			.map((component) =>
				!ALLOWED.test(component)
					? { component, messageId: 'invalidChar' }
					: !ALPHANUMERIC.test(component)
						? { component, messageId: 'noAlphanumeric' }
						: undefined
			)
			.find(Boolean);
		if (!invalid) return {};
		return {
			Program(node) {
				context.report({
					node,
					messageId: invalid.messageId,
					data: { component: invalid.component }
				});
			}
		};
	}
};
