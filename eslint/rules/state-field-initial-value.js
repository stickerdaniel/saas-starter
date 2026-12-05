/**
 * ESLint rule: state-field-initial-value
 *
 * Reports a constructor write to a class field declared with `$state(...)` or
 * `$state.raw(...)`. An effect teardown that runs in the flush that constructs the
 * instance reads the placeholder instead of the written value. Writes inside a
 * nested function run later and stay allowed.
 *
 * ❌ #id = $state<string | null>(null); constructor(id) { this.#id = id; }
 * ✅ #id: string | null;                 constructor(id) { this.#id = $state(id); }
 */

function stateRune(node) {
	if (node?.type !== 'CallExpression') return null;
	const { callee } = node;
	if (callee.type === 'Identifier') return callee.name === '$state' ? '$state' : null;
	const raw =
		callee.type === 'MemberExpression' &&
		!callee.computed &&
		callee.object.type === 'Identifier' &&
		callee.object.name === '$state' &&
		callee.property.type === 'Identifier' &&
		callee.property.name === 'raw';
	return raw ? '$state.raw' : null;
}

function memberKey(node) {
	if (node.type === 'PropertyDefinition' && (node.static || node.computed)) return null;
	const key = node.type === 'MemberExpression' ? node.property : node.key;
	if (key.type === 'Literal' && typeof key.value === 'string') return key.value;
	if (node.computed) return null;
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
				'Create `{{field}}` with its value at the top level of the constructor: declare `{{field}}: Type;` and write `this.{{field}} = {{rune}}(value)`, computing the value first when it depends on a branch. An effect teardown in the flush that constructs the instance reads a `{{rune}}(placeholder)` field as the placeholder.'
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
					const rune = field === null ? undefined : fields.get(field);
					if (rune) {
						context.report({ node, messageId: 'constructorWrite', data: { field, rune } });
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
				const fields = new Map();
				for (const member of node.body) {
					if (member.type !== 'PropertyDefinition') continue;
					const rune = stateRune(member.value);
					const field = rune && memberKey(member);
					if (field) fields.set(field, rune);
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
