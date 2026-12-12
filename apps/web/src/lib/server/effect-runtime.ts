import type { RequestEvent } from '@sveltejs/kit';
import * as Cause from 'effect/Cause';
import * as Context from 'effect/Context';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import * as ManagedRuntime from 'effect/ManagedRuntime';
import { MixedScheduler } from 'effect/Scheduler';
import { consoleLogging } from '@repo/backend/shared/effect/console-logging.ts';

export class ServerRequest extends Context.Service<ServerRequest, RequestEvent>()(
	'ServerRequest'
) {}

const runOptions =
	globalThis.navigator?.userAgent === 'Cloudflare-Workers'
		? { scheduler: new MixedScheduler('sync') }
		: {};
const runtime = ManagedRuntime.make(consoleLogging);
runtime.runSync(Effect.void);

export async function runServerEffect<A, E>(effect: Effect.Effect<A, E>): Promise<A> {
	const exit = await runtime.runPromiseExit(effect, runOptions);
	if (Exit.isSuccess(exit)) return exit.value;
	throw Cause.squash(exit.cause);
}

export const runRequestEffect = <A, E>(
	event: RequestEvent,
	effect: Effect.Effect<A, E, ServerRequest>
): Promise<A> => runServerEffect(Effect.provideService(effect, ServerRequest, event));

export const fromPromise = <A>(run: () => PromiseLike<A>): Effect.Effect<A, unknown> =>
	Effect.tryPromise({ try: run, catch: (error) => error });
