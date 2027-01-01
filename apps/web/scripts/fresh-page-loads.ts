import { statSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import type { Plugin } from 'vite';

const CLOCK_SLACK = 50;

/**
 * Renders each page from the files on disk, also when the watcher missed a change.
 *
 * Vite watches a file outside its root by inode. Git replaces a file instead of writing into it,
 * and Linux often gives the new file the inode number of the old one: the watcher then stays on
 * the removed file. A page request can also arrive before the watcher reports a change.
 *
 * Each request that Vite leaves to SvelteKit drops the loaded modules whose file changed since
 * the request before it.
 */
export function freshPageLoads(): Plugin {
	return {
		name: 'fresh-page-loads',
		apply: 'serve',
		configureServer: {
			order: 'pre',
			handler(server) {
				let checkedAt = Date.now();
				return () => {
					server.middlewares.use((_request, _response, next) => {
						const since = checkedAt - CLOCK_SLACK;
						checkedAt = Date.now();
						for (const { moduleGraph } of Object.values(server.environments)) {
							for (const file of moduleGraph.fileToModulesMap.keys()) {
								if (!isAbsolute(file)) continue;
								const stats = statSync(file, { throwIfNoEntry: false });
								if (stats && stats.ctimeMs >= since) moduleGraph.onFileChange(file);
							}
						}
						next();
					});
				};
			}
		}
	};
}
