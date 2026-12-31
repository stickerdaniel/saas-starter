const JSON_FILE = /\.json$/;

export default {
	meta: {
		type: 'problem',
		docs: { description: "Import JSON with `with { type: 'json' }`" },
		fixable: 'code',
		schema: [],
		messages: {
			missingAttribute:
				"Import `{{source}}` with `with { type: 'json' }`. When one import of a JSON file has the attribute and another lacks it, `convex deploy` stops without an error message."
		}
	},
	create(context) {
		const check = (node, attributes) => {
			const { source } = node;
			if (source?.type !== 'Literal' || !JSON_FILE.test(source.value) || attributes?.length) return;
			context.report({
				node,
				messageId: 'missingAttribute',
				data: { source: source.value },
				fix: (fixer) => fixer.insertTextAfter(source, " with { type: 'json' }")
			});
		};
		return {
			ImportDeclaration(node) {
				if (node.importKind !== 'type') check(node, node.attributes);
			},
			ExportNamedDeclaration(node) {
				if (node.exportKind !== 'type') check(node, node.attributes);
			},
			ExportAllDeclaration(node) {
				if (node.exportKind !== 'type') check(node, node.attributes);
			},
			ImportExpression(node) {
				const { source, options } = node;
				if (options || source.type !== 'Literal' || !JSON_FILE.test(source.value)) return;
				context.report({
					node,
					messageId: 'missingAttribute',
					data: { source: source.value },
					fix: (fixer) => fixer.insertTextAfter(source, ", { with: { type: 'json' } }")
				});
			}
		};
	}
};
