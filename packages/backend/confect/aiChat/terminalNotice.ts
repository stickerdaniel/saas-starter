import { abortStream, saveMessages } from '@convex-dev/agent';
import { components } from '../../convex/_generated/api';
import type { ActionCtx, MutationCtx } from '../../convex/_generated/server';
import type { AiChatNotice } from '../constants';

export async function saveTerminalNotice(
	ctx: ActionCtx | MutationCtx,
	turn: { threadId: string; promptMessageId: string; userId?: string },
	{ content, notice }: { content: string; notice?: AiChatNotice }
) {
	const { messages: saved } = await saveMessages(ctx, components.agent, {
		threadId: turn.threadId,
		userId: turn.userId,
		promptMessageId: turn.promptMessageId,
		failPendingSteps: true,
		messages: [{ role: 'assistant', content }],
		...(notice
			? { metadata: [{ provider: 'system', providerMetadata: { system: { notice } } }] }
			: {})
	});
	const [first] = saved;
	if (first) {
		await abortStream(ctx, components.agent, {
			threadId: turn.threadId,
			order: first.order,
			reason: 'AI chat reply failed'
		});
	}
}
