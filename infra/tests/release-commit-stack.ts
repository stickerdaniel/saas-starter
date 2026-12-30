import * as Alchemy from 'alchemy';
import * as Command from 'alchemy/Command';
import * as Output from 'alchemy/Output';
import { localState } from 'alchemy/State';
import { passphraseEncryption } from 'alchemy/State/PassphraseEncryption';
import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';
import { spine } from '../alchemy.run.ts';
import { stackInputs } from '../inputs.ts';
import { STACK_NAME } from '../product.ts';
import { resolveStage } from '../stage.ts';

export default Alchemy.Stack(
	STACK_NAME,
	{
		providers: Command.providers(),
		state: localState().pipe(Layer.provide(passphraseEncryption()), Layer.orDie)
	},
	Effect.gen(function* () {
		const stage = resolveStage(yield* Alchemy.Stage, process.env, (_kind, url) => url);
		return yield* spine(
			stage,
			stackInputs(process.env),
			{
				url: Output.literal('https://stand-in.convex.cloud'),
				siteUrl: Output.literal('https://stand-in.convex.site'),
				gateEnv: {},
				functions: (rootDir) =>
					Effect.map(
						Command.Exec('Functions', {
							command: `${process.env.STAND_IN_STEP} Functions`,
							memo: false,
							env: { ROOT: rootDir }
						}),
						({ hash }) => ({ hash: hash.input.pipe(Output.map(String)) })
					)
			},
			{
				build: () => Effect.succeed({ artifact: Output.literal('artifact') }),
				publish: (_built, after) =>
					Effect.map(
						Command.Exec('Web', {
							command: `${process.env.STAND_IN_STEP} Web`,
							memo: false,
							env: { AFTER: after.pipe(Output.map(String)) }
						}),
						() => ({ workerUrl: stage.origin })
					)
			}
		);
	})
);
