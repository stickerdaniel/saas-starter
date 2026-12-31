import { expect, it } from 'vitest';

it('loads a component style before its component is compiled', async () => {
	await expect(
		import('./test-fixtures/StyledComponent.svelte?svelte&type=style&lang.css')
	).resolves.toHaveProperty('default', '');
});
