import * as fs from 'node:fs';
import * as path from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { HeavySuiteSequencer } from './vitest-sequencer';

const ROOT = path.resolve(import.meta.dirname, '..');

/** The value of the property `name` when `node` is an object literal. */
function property(node: ts.Node | undefined, name: string): ts.Expression | undefined {
	if (!node || !ts.isObjectLiteralExpression(node)) return undefined;
	return node.properties.find(
		(entry): entry is ts.PropertyAssignment =>
			ts.isPropertyAssignment(entry) && entry.name.getText() === name
	)?.initializer;
}

describe('heavy suite sequencer', () => {
	it('is the sequencer of the root Vitest config', () => {
		const configPath = path.join(ROOT, 'vite.config.ts');
		const source = ts.createSourceFile(
			configPath,
			fs.readFileSync(configPath, 'utf-8'),
			ts.ScriptTarget.Latest,
			true
		);
		const imported = source.statements.some((statement) => {
			if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)) {
				return false;
			}
			const bindings = statement.importClause?.namedBindings;
			return (
				/^\.\/scripts\/vitest-sequencer(\.ts)?$/.test(statement.moduleSpecifier.text) &&
				!statement.importClause?.isTypeOnly &&
				bindings !== undefined &&
				ts.isNamedImports(bindings) &&
				bindings.elements.some(
					(element) =>
						!element.isTypeOnly &&
						!element.propertyName &&
						element.name.text === HeavySuiteSequencer.name
				)
			);
		});
		expect(imported, `vite.config.ts imports ${HeavySuiteSequencer.name}`).toBe(true);

		const rootTests: ts.Expression[] = [];
		const visit = (node: ts.Node): void => {
			if (
				ts.isPropertyAssignment(node) &&
				node.name.getText() === 'test' &&
				property(node.initializer, 'projects')
			) {
				rootTests.push(node.initializer);
			}
			ts.forEachChild(node, visit);
		};
		visit(source);
		expect(rootTests).toHaveLength(1);
		const sequencer = property(property(rootTests[0], 'sequence'), 'sequencer');
		expect(sequencer?.getText()).toBe(HeavySuiteSequencer.name);
	});
});
