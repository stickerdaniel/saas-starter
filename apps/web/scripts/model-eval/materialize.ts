import type { UIMessageChunk } from 'ai';
import type { UIMessage } from '@convex-dev/agent';
import {
	blankUIMessage,
	updateFromUIMessageChunks
} from '@repo/backend/shared/chat/core/stream-materialization.ts';
import { transformToDisplayMessage } from '../../src/lib/chat/core/display-message-processor.ts';
import { StreamCacheManager } from '../../src/lib/chat/core/stream-cache.ts';
import type { ChatMessage } from '@repo/backend/shared/chat/core/types.ts';
import type { MaterializedAssistant } from './types.ts';

/**
 * Run collected stream parts through the SAME pipeline the live chat UI uses
 * (updateFromUIMessageChunks -> transformToDisplayMessage). A capability
 * only counts as passing if its reasoning/tool/text parts survive this transform
 * in the shape the app renders, not just if the raw bytes arrived.
 */
export async function materializeFromStreamParts(
	chunks: UIMessageChunk[],
	streamId = 'eval-stream-1'
): Promise<MaterializedAssistant> {
	const streamMessage = {
		streamId,
		status: 'finished' as const,
		order: 1,
		stepOrder: 0,
		agentName: 'model-eval'
	};
	const uiMessage = await updateFromUIMessageChunks(
		blankUIMessage(streamMessage, 'model-eval-thread'),
		chunks
	);

	const persisted: ChatMessage = {
		id: 'eval-assistant-1',
		_creationTime: Date.now(),
		role: 'assistant',
		status: 'success',
		order: 1,
		stepOrder: 0,
		text: uiMessage.text ?? '',
		parts: uiMessage.parts as ChatMessage['parts']
	};

	const display = transformToDisplayMessage(persisted, {
		streamMessageMap: new Map([[1, uiMessage]]),
		streamCache: new StreamCacheManager()
	});

	return {
		uiMessage,
		displayText: display.displayText,
		displayReasoning: display.displayReasoning,
		parts: (display.parts ?? uiMessage.parts) as UIMessage['parts']
	};
}
