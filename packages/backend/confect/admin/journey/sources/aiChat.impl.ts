import { FunctionImpl, GroupImpl } from '../../../_generated/server';
import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';
import { readAiChat } from './aiChat';
import aiChat from './aiChat.spec';

export default GroupImpl.make(aiChat).pipe(
	Layer.provide([
		FunctionImpl.make(aiChat, 'read', (request) =>
			Effect.gen(function* () {
				return yield* readAiChat(request);
			})
		)
	]),
	GroupImpl.finalize
);
