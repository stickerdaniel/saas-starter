/** Exact pins and one version per dependency across the workspace manifests. */
type Pins = Readonly<Record<string, string>>;

export interface Manifest {
	readonly workspaces?: readonly string[];
	readonly dependencies?: Pins;
	readonly devDependencies?: Pins;
	readonly optionalDependencies?: Pins;
	readonly peerDependencies?: Pins;
	readonly overrides?: Pins;
	readonly patchedDependencies?: Pins;
}

const SECTIONS = ['dependencies', 'devDependencies', 'optionalDependencies'] as const;
const EXCEPTIONS = new Set(['knip']);
const EXACT = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;

function exactProblem(version: string, where: string): string[] {
	if (version.startsWith('workspace:')) return [];
	const pinned = version.startsWith('npm:') ? version.slice(version.lastIndexOf('@') + 1) : version;
	return EXACT.test(pinned) ? [] : [`${where} holds ${version}, which is not an exact version`];
}

export function versionProblems(manifests: ReadonlyMap<string, Manifest>): string[] {
	const pins = new Map<string, Map<string, string[]>>();
	const inexact: string[] = [];
	const pin = (name: string, version: string, where: string) => {
		inexact.push(...exactProblem(version, `${where} ${name}`));
		if (EXCEPTIONS.has(name) || version.startsWith('workspace:')) return;
		const versions = pins.get(name) ?? new Map<string, string[]>();
		versions.set(version, [...(versions.get(version) ?? []), where]);
		pins.set(name, versions);
	};
	for (const [path, manifest] of manifests) {
		for (const section of SECTIONS) {
			for (const [name, version] of Object.entries(manifest[section] ?? {})) {
				pin(name, version, `${path} ${section}`);
			}
		}
		for (const [name, version] of Object.entries(manifest.overrides ?? {})) {
			pin(name, version, `${path} overrides`);
		}
		for (const entry of Object.keys(manifest.patchedDependencies ?? {})) {
			inexact.push(
				...exactProblem(
					entry.slice(entry.lastIndexOf('@') + 1),
					`${path} patchedDependencies ${entry}`
				)
			);
		}
	}
	const conflicts = [...pins]
		.filter(([, versions]) => versions.size > 1)
		.map(
			([name, versions]) =>
				`${name}: ${[...versions].map(([version, where]) => `${version} in ${where.join(', ')}`).join('; ')}`
		);
	return [...inexact, ...conflicts];
}
