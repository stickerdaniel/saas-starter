import * as Convex from '@alchemy.run/convex';
import * as Alchemy from 'alchemy';
import { localState } from 'alchemy/State';
import { passphraseEncryption } from 'alchemy/State/PassphraseEncryption';
import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';
import { required } from '../inputs.ts';
import { PRODUCT } from '../product.ts';
import { resolveStage } from '../stage.ts';
import { convexCloudBackend } from '../targets/convex-cloud.ts';

const hosting = { web: 'cloudflare', backend: 'cloud' } as const;

export default Alchemy.Stack(
	'ConvexCloudStandIn',
	{
		providers: Convex.providers(),
		state: localState().pipe(Layer.provide(passphraseEncryption()), Layer.orDie)
	},
	Effect.gen(function* () {
		const stage = resolveStage(yield* Alchemy.Stage, process.env, (_kind, url) => url, {
			...PRODUCT,
			hosting: { production: hosting, preview: hosting }
		});
		if (stage.backend.kind !== 'cloud') throw new Error('The stand-in stack needs Convex Cloud.');
		const backend = yield* convexCloudBackend(stage, stage.backend, {
			name: required(process.env, 'STAND_IN_RUN_KEY'),
			expiresAt: Number.MAX_SAFE_INTEGER
		});
		return { url: backend.url };
	})
);
