import * as NodeServices from '@effect/platform-node/NodeServices';
import * as Cause from 'effect/Cause';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import * as Layer from 'effect/Layer';
import * as CliConfig from 'effect/cli/CliConfig';
import * as CliError from 'effect/cli/CliError';
import * as Command from 'effect/cli/Command';
import * as GlobalFlag from 'effect/cli/GlobalFlag';

export const handler =
	<Input>(run: (input: Input) => unknown) =>
	(input: Input) =>
		Effect.promise(async () => run(input));

const services = Layer.merge(NodeServices.layer, CliConfig.layer({ builtIns: [GlobalFlag.Help] }));

export async function runCli<Name extends string, Input, ContextInput>(
	command: Command.Command<Name, Input, ContextInput, never, Command.Environment>,
	args: readonly string[] = process.argv.slice(2)
): Promise<boolean> {
	const exit = await Effect.runPromiseExit(
		Command.runWith(command, { version: '' })(args).pipe(Effect.provide(services))
	);
	if (Exit.isSuccess(exit)) return true;
	const error = Cause.squash(exit.cause);
	if (CliError.isCliError(error)) return false;
	throw error;
}
