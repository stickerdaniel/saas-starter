/**
 * ESLint rule: state-field-initial-value
 *
 * Reports a constructor write to a class field declared with `$state(...)` or
 * `$state.raw(...)`. The field then holds its placeholder until the constructor's
 * flush ends, and an effect teardown that runs in that flush reads the placeholder.
 * Writes inside a nested function run later and stay allowed.
 *
 * ❌ #id = $state<string | null>(null); constructor(id) { this.#id = id; }
 * ✅ #id: string | null;                 constructor(id) { this.#id = $state(id); }
 */

function isStateRune(node) {
	if (node?.type !== 'CallExpression') return false;
	const { callee } = node;
	if (callee.type === 'Identifier') return callee.name === '$state';
	return (
		callee.type === 'MemberExpression' &&
		!callee.computed &&
		callee.object.type === 'Identifier' &&
		callee.object.name === '$state' &&
		callee.property.type === 'Identifier' &&
		callee.property.name === 'raw'
	);
}

function memberKey(node) {
	if (node.computed) return null;
	if (node.type === 'PropertyDefinition' ? node.static : false) return null;
	const key = node.type === 'MemberExpression' ? node.property : node.key;
	if (key.type === 'PrivateIdentifier') return `#${key.name}`;
	if (key.type === 'Identifier') return key.name;
	return null;
}

const SCOPES = new Set([
	'FunctionDeclaration',
	'FunctionExpression',
	'ArrowFunctionExpression',
	'ClassDeclaration',
	'ClassExpression'
]);

export default {
	meta: {
		type: 'problem',
		docs: {
			description:
				'Create a $state class field with its value instead of writing it in the constructor'
		},
		schema: [],
		messages: {
			constructorWrite:
				'Create `{{field}}` with its value in the constructor: declare `{{field}}: Type;` and write `this.{{field}} = $state(value)`. A field declared as `$state(placeholder)` keeps the placeholder until the flush that constructs the instance ends, so an effect teardown in that flush reads the placeholder.'
		}
	},
	create(context) {
		function constructorWrites(body, fields) {
			const pending = [body];
			while (pending.length > 0) {
				const node = pending.pop();
				if (
					node.type === 'AssignmentExpression' &&
					node.left.type === 'MemberExpression' &&
					node.left.object.type === 'ThisExpression'
				) {
					const field = memberKey(node.left);
					if (field && fields.has(field)) {
						context.report({ node, messageId: 'constructorWrite', data: { field } });
					}
				}
				for (const [key, value] of Object.entries(node)) {
					if (key === 'parent') continue;
					for (const child of Array.isArray(value) ? value : [value]) {
						if (child && typeof child.type === 'string' && !SCOPES.has(child.type)) {
							pending.push(child);
						}
					}
				}
			}
		}

		return {
			ClassBody(node) {
				const fields = new Set();
				for (const member of node.body) {
					if (member.type !== 'PropertyDefinition' || !isStateRune(member.value)) continue;
					const field = memberKey(member);
					if (field) fields.add(field);
				}
				if (fields.size === 0) return;
				const constructor = node.body.find(
					(member) => member.type === 'MethodDefinition' && member.kind === 'constructor'
				);
				if (constructor?.value.body) constructorWrites(constructor.value.body, fields);
			}
		};
	}
};
