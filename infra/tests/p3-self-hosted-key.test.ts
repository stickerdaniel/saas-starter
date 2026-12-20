import * as SelfHosted from '@alchemy.run/convex/SelfHosted';
import * as Provider from 'alchemy/Provider';
import { noopSession } from 'alchemy/Report';
import { describe, expect, it } from 'bun:test';
import * as Effect from 'effect/Effect';
import * as Redacted from 'effect/Redacted';

const INSTANCE = 'saas-starter-selfhost';
const SECRET = '4361726e697461732c206c69746572616c6c79206d65616e696e6720226c6974';

describe('self-hosted Convex providers', () => {
	it('mint an admin key for the instance without a cloud provider', async () => {
		const key = await Effect.runPromise(
			Effect.gen(function* () {
				const provider = yield* Provider.findProvider(SelfHosted.AdminKey);
				return yield* provider.reconcile({
					id: 'AdminKey',
					fqn: 'AdminKey',
					instanceId: 'i1',
					news: { instanceName: INSTANCE, instanceSecret: Redacted.make(SECRET) },
					olds: undefined,
					output: undefined,
					session: noopSession,
					bindings: []
				});
			}).pipe(Effect.provide(SelfHosted.providers()))
		);
		expect(key.instanceName).toBe(INSTANCE);
		expect(Redacted.value(key.value)).toMatch(new RegExp(`^${INSTANCE}\\|[0-9a-f]{32,}$`));
	});
});
