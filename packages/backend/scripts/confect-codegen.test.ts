import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { checkoutLockPath, withCheckoutLock } from './checkout-lock';
import { CodegenError, confectPreflight, regenerate, type Codegen } from './confect-codegen';

const RECORDING_CLI = `import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
mkdirSync('confect/_generated', { recursive: true });
writeFileSync('confect/_generated/profile.txt', String(process.env.CAPABILITY_PROFILE));
writeFileSync('convex/notes.ts', 'export const notes = 2;\\n');
rmSync('convex/stale.ts', { force: true });
`;

const FAILING_CLI = `console.error('broken spec');\nprocess.exit(3);\n`;

const HANDSHAKE_CLI = `import { existsSync, writeFileSync } from 'node:fs';
writeFileSync('started', '');
const deadline = Date.now() + 10_000;
while (!existsSync('released')) {
	if (Date.now() > deadline) process.exit(4);
	await new Promise((resolve) => setTimeout(resolve, 20));
}
`;

const checkouts: string[] = [];

function checkout(cli: string): string {
	const root = mkdtempSync(path.join(tmpdir(), 'confect-codegen-'));
	checkouts.push(root);
	const entry = path.join(root, 'node_modules/@confect/cli/bin/confect.mjs');
	mkdirSync(path.dirname(entry), { recursive: true });
	writeFileSync(entry, cli);
	mkdirSync(path.join(root, 'convex'));
	writeFileSync(path.join(root, 'convex/notes.ts'), 'export const notes = 1;\n');
	writeFileSync(path.join(root, 'convex/stale.ts'), 'export const stale = 1;\n');
	return root;
}

const preflight = (root: string, codegen?: Codegen) =>
	confectPreflight(root, { codegen, generateContent: () => {} });

afterEach(() => {
	vi.unstubAllEnvs();
	for (const root of checkouts.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe('confect codegen preflight', () => {
	it('runs the CLI in the checkout with the local profile and reports its writes', async () => {
		const root = checkout(RECORDING_CLI);
		vi.stubEnv('CAPABILITY_PROFILE', 'production');

		const result = await preflight(root);

		expect(readFileSync(path.join(root, 'confect/_generated/profile.txt'), 'utf8')).toBe('local');
		expect(process.env.CAPABILITY_PROFILE).toBe('production');
		expect(result).toEqual({
			added: ['confect/_generated/profile.txt'],
			changed: ['convex/notes.ts'],
			removed: ['convex/stale.ts']
		});
	});

	it('fails with the CLI output when the CLI exits non-zero', async () => {
		const root = checkout(FAILING_CLI);

		const run = preflight(root);

		await expect(run).rejects.toThrow(CodegenError);
		await expect(run).rejects.toThrow(/exited with 3:\n[\s\S]*broken spec/);
	});

	it('lets the caller react while the CLI runs', async () => {
		const root = checkout(HANDSHAKE_CLI);
		const release = setInterval(() => {
			if (existsSync(path.join(root, 'started'))) writeFileSync(path.join(root, 'released'), '');
		}, 20);

		try {
			await expect(preflight(root)).resolves.toBeDefined();
		} finally {
			clearInterval(release);
		}
	});

	it('reports generated files the push changes', async () => {
		const root = checkout(RECORDING_CLI);

		const result = await regenerate(root, {
			codegen: () => {},
			generateContent: () => {},
			signal: new AbortController().signal,
			push: async (directory) => writeFileSync(path.join(directory, 'convex/notes.ts'), 'pushed\n')
		});

		expect(result).toEqual({ added: [], changed: ['convex/notes.ts'], removed: [] });
	});

	it('waits for the checkout lock before it runs the codegen', async () => {
		const root = checkout(RECORDING_CLI);
		const codegen = vi.fn<Codegen>();
		let pending: Promise<unknown> | undefined;

		await withCheckoutLock(root, async () => {
			pending = preflight(root, codegen);
			await new Promise((resolve) => setTimeout(resolve, 300));
			expect(codegen).not.toHaveBeenCalled();
		});

		await pending;
		expect(codegen).toHaveBeenCalledTimes(1);
		expect(existsSync(checkoutLockPath(root))).toBe(false);
	});
});
