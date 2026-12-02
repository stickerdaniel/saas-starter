#!/usr/bin/env bun
/**
 * apply-layout.ts: apply the version 3 move table to this checkout's tracked paths and
 * import specifiers. It reports and plans; it moves no file.
 *
 *   --check        every tracked path lands on exactly one destination; exits 1 otherwise
 *   --renames      `<from>\t<to>` for each path that moves, `<from>\t-` for each one deleted
 *   --specifiers   `<file>\t<specifier>\t<new specifier>` for each import the move breaks
 *   --stragglers   tracked paths that still sit where the table moves them away from
 *   --edges        `<from>\t<to>` for each pair the dependency rule forbids under the table;
 *                  exits 1 when the table does not map the checkout
 *
 * The table is `layout/v3.ts` plus the product's `.upstream-sync.layout.ts`, whose default
 * export is `{ rules: MoveRule[], knownEdges?: [from, to][] }` for the product's own roots and
 * the forbidden pairs it keeps until its move.
 *
 * Before its first mapper command, a fork syncs to the parent of the move commit while flat and
 * runs `bun install` there. A module that does not resolve ends the command with exit 2, the
 * specifier, the importing file and that sentence; exit 1 is a check that ran and failed.
 *
 * Usage:
 *   bun .agents/skills/upstream-sync/scripts/apply-layout.ts --check
 */
const { refuseUnresolved } = await import('./load-boundary');

async function loadMapper() {
	try {
		return await import('./layout-mapper');
	} catch (error) {
		return refuseUnresolved(error);
	}
}

const { main } = await loadMapper();
await main(process.argv.slice(2));
