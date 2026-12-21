import type { Input } from 'alchemy/Input';
import type * as Output from 'alchemy/Output';
import type * as Effect from 'effect/Effect';
import type * as Redacted from 'effect/Redacted';

export type GateEnv = Readonly<
	Record<string, Input<string | Redacted.Redacted<string> | undefined>>
>;

export interface BackendHandle<R> {
	readonly url: Output.Output<string>;
	readonly siteUrl: Output.Output<string>;
	readonly gateEnv: GateEnv;
	readonly functions: (
		rootDir: Output.Output<string>
	) => Effect.Effect<{ readonly hash: Output.Output<string> }, never, R>;
}
