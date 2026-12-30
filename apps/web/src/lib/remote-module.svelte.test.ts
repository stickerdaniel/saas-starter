import { expect, it } from 'vitest';
import { sentryBundled } from './__fixtures__/build-constant.remote';

it('a component test can import a remote module that reads a build constant', () => {
	expect(sentryBundled).toBeTypeOf('function');
});
