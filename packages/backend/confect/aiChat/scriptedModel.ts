import type { LanguageModelV4, LanguageModelV4StreamPart } from '@ai-sdk/provider';
import * as Context from 'effect/Context';
import * as Schedule from 'effect/Schedule';
import * as Stream from 'effect/Stream';

const STEPS = 300;
const STEP_INTERVAL = '100 millis';

const scriptedParts = Stream.make<LanguageModelV4StreamPart[]>(
	{ type: 'stream-start', warnings: [] },
	{ type: 'text-start', id: 'text' }
).pipe(
	Stream.concat(
		Stream.range(1, STEPS).pipe(
			Stream.map((step): LanguageModelV4StreamPart => ({
				type: 'text-delta',
				id: 'text',
				delta: `Step ${step}. `
			})),
			Stream.schedule(Schedule.spaced(STEP_INTERVAL))
		)
	),
	Stream.concat(
		Stream.make<LanguageModelV4StreamPart[]>(
			{ type: 'text-delta', id: 'text', delta: 'All steps done.' },
			{ type: 'text-end', id: 'text' },
			{
				type: 'finish',
				finishReason: { unified: 'stop', raw: 'stop' },
				usage: {
					inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
					outputTokens: { total: 1, text: 1, reasoning: 0 }
				}
			}
		)
	)
);

/** Takes 30 seconds to write one reply and calls no provider, so a test can act while it runs. */
export const slowScriptedModel: LanguageModelV4 = {
	specificationVersion: 'v4',
	provider: 'scripted',
	modelId: 'slow-steps',
	supportedUrls: {},
	doGenerate: () => Promise.reject(new Error('The scripted model only streams')),
	doStream: async ({ abortSignal }) => ({
		stream: Stream.toReadableStreamWith(scriptedParts, Context.empty(), { signal: abortSignal })
	})
};
