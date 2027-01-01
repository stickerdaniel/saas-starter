import { abortStream, saveMessages } from '@convex-dev/agent';
import type { MessageDoc } from '@convex-dev/agent/validators';
import { components } from '../../convex/_generated/api';
import type { ActionCtx, MutationCtx } from '../../convex/_generated/server';
import { AI_CHAT_STOPPED_NOTICE, type AiChatNotice } from '../constants';

export const noticeOf = (row: MessageDoc): unknown => row.providerMetadata?.system?.notice;

export async function saveTerminalNotice(
	ctx: ActionCtx | MutationCtx,
	turn: { threadId: string; promptMessageId: string; userId?: string },
	{ content, notice }: { content: string; notice: AiChatNotice }
) {
	const stopped = notice === AI_CHAT_STOPPED_NOTICE;
	const { messages: saved } = await saveMessages(ctx, components.agent, {
		threadId: turn.threadId,
		userId: turn.userId,
		promptMessageId: turn.promptMessageId,
		failPendingSteps: !stopped,
		messages: [{ role: 'assistant', content }],
		metadata: [{ provider: 'system', providerMetadata: { system: { notice } } }]
	});
	const [first] = saved;
	if (first) {
		await abortStream(ctx, components.agent, {
			threadId: turn.threadId,
			order: first.order,
			reason: stopped ? 'AI chat reply stopped' : 'AI chat reply failed'
		});
	}
}
