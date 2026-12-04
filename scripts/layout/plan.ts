import { WORKSPACES } from '../../.agents/skills/upstream-sync/layout/v3.ts';
import { manifestText, plannedManifests } from './manifests.ts';
import { treeText } from './replacements.ts';
import { treeFiles, V2_ROOT_FIXTURE, type Run, type TreeView } from './run.ts';

const plannedTrees = new WeakMap<readonly string[], TreeView>();

/**
 * The tree the steps will write, read before the move: each file's text is the flat text with the
 * planned specifier rewrites and its replacement, a project file's text, or a planned manifest.
 */
export function plannedTree(run: Run): TreeView {
	const known = plannedTrees.get(run.flatPaths);
	if (known) return known;
	const manifests = plannedManifests(run);
	const texts = new Map<string, () => string>();
	for (const from of run.flatPaths) {
		const to = run.table.place(from)?.to;
		if (to) texts.set(to, () => treeText(run, from));
	}
	for (const { path, text } of run.inputs.projectFiles) texts.set(path, () => text);
	texts.set(V2_ROOT_FIXTURE, () => run.flatFile('package.json'));
	for (const [workspace, manifest] of manifests) {
		texts.set(`${WORKSPACES[workspace].root}package.json`, () =>
			manifestText(run, workspace, manifest)
		);
	}
	const cache = new Map<string, string>();
	const tree: TreeView = {
		files: treeFiles(run),
		text: (path) => {
			const cached = cache.get(path);
			if (cached !== undefined) return cached;
			const read = texts.get(path);
			if (!read) throw new Error(`${path} is no file of the planned tree`);
			const text = read();
			cache.set(path, text);
			return text;
		}
	};
	plannedTrees.set(run.flatPaths, tree);
	return tree;
}
