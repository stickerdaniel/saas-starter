import type { MessagePart, MessageStatus } from '@repo/backend/shared/chat/core/types.ts';
import {
	toToolPhase,
	toToolRenderPart,
	type ToolPart,
	type ToolPhase
} from './tool-part-adapter.js';
import {
	getActiveStreamingPartIndex,
	getActiveStreamingReasoningIndex,
	getReasoningKey,
	LEADING_REASONING_KEY
} from './reasoning-parts.js';

export { LEADING_REASONING_KEY };

/**
 * A renderable message part in chronological order.
 *
 * `key` is both the Svelte `{#each}` identity and the suffix of the accordion open-state
 * key (`${message.id}:${key}`). The leading reasoning block keys to
 * {@link LEADING_REASONING_KEY} (see `getReasoningKey`), so it stays mounted and keeps its
 * open-state across the connecting → thinking transition; later reasoning blocks are keyed
 * by their ordinal among the reasoning blocks, which survives the same transition.
 */
export type OrderedPart =
	| { kind: 'reasoning'; text: string; isStreaming: boolean; hasContent: boolean; key: string }
	| { kind: 'tool'; toolPart: ToolPart; phase: ToolPhase; key: string }
	| { kind: 'text'; text: string; isStreaming: boolean; key: string };

/**
 * Derive renderable parts for chronological rendering.
 *
 * Non-renderable parts (e.g. `step-start`) are dropped, so a message whose only part is
 * `step-start` returns `[]` and the caller keeps the connecting fallback mounted instead
 * of rendering an empty list.
 */
/**
 * How many parts of `type` come before `index`. The array position itself cannot
 * key a part, because the views of one message place their `step-start` parts
 * differently: the live stream opens a step before each thought, the persisted
 * row before each tool call (measured), so the same answer sits at a different
 * index in each and a keyed block would remount it mid-handover.
 */
function ordinalAmongType(parts: MessagePart[], index: number, type: string): number {
	let ordinal = 0;
	for (let before = 0; before < index; before += 1) {
		if (parts[before]?.type === type) ordinal += 1;
	}
	return ordinal;
}

function toolPartKey(
	toolCallId: string | undefined,
	streamId: string | undefined,
	index: number
): string {
	if (toolCallId) return `tool-call-${toolCallId}`;
	if (streamId) return `tool-stream-${streamId}`;
	return `tool-index-${index}`;
}

export function deriveOrderedParts(
	parts: MessagePart[] | undefined,
	status: MessageStatus
): OrderedPart[] {
	const messageParts = parts ?? [];
	const isMessageInProgress = status === 'pending' || status === 'streaming';
	const activeReasoningIndex = getActiveStreamingReasoningIndex(messageParts, isMessageInProgress);
	// Source, file and data parts annotate an open text stream and a step-start
	// only opens the next step; tools and unknown parts remain boundaries. The
	// shared selector follows that AI SDK lifecycle for text and reasoning alike.
	const activePartIndex = getActiveStreamingPartIndex(messageParts, isMessageInProgress);
	const activeTextIndex = messageParts[activePartIndex]?.type === 'text' ? activePartIndex : -1;

	return messageParts
		.map((p, idx): OrderedPart | null => {
			if (p.type === 'reasoning') {
				const text = (p as { text?: string }).text ?? '';
				return {
					kind: 'reasoning',
					text,
					isStreaming: idx === activeReasoningIndex,
					hasContent: !!text,
					key: getReasoningKey(messageParts, idx)
				};
			}
			if (p.type === 'text') {
				return {
					kind: 'text',
					text: (p as { text?: string }).text ?? '',
					isStreaming: idx === activeTextIndex,
					key: `text-${ordinalAmongType(messageParts, idx, 'text')}`
				};
			}
			const toolPart = toToolRenderPart(p);
			if (toolPart) {
				return {
					kind: 'tool',
					toolPart,
					phase: toToolPhase(toolPart.state, status),
					// Every kind prefixes its own key, because all of them are siblings in one
					// keyed block. A raw tool call id shares that namespace with the reasoning
					// and text keys, and the provider decides what it contains.
					key: toolPartKey(
						toolPart.toolCallId,
						'streamId' in p && typeof p.streamId === 'string' ? p.streamId : undefined,
						idx
					)
				};
			}
			return null;
		})
		.filter((p): p is OrderedPart => p !== null);
}

/** A run of consecutive reasoning and tool parts that renders as one Trace. */
export type TraceBlock = {
	kind: 'trace';
	key: string;
	items: Array<Exclude<OrderedPart, { kind: 'text' }>>;
};

/**
 * Group ordered parts the way the AI Elements patterns stack their lines: consecutive
 * reasoning and tool parts share one Trace and text ends it. A Trace is keyed by its first
 * part, so parts appended while a reply streams keep it mounted, and a Trace that opens
 * with the leading reasoning keeps its key across the connecting → thinking transition.
 */
export function groupTraces(
	items: OrderedPart[]
): Array<TraceBlock | Extract<OrderedPart, { kind: 'text' }>> {
	const groups: Array<TraceBlock | Extract<OrderedPart, { kind: 'text' }>> = [];
	let open: TraceBlock | undefined;
	for (const item of items) {
		if (item.kind === 'text') {
			groups.push(item);
			open = undefined;
		} else if (open) {
			open.items.push(item);
		} else {
			open = { kind: 'trace', key: `trace-${item.key}`, items: [item] };
			groups.push(open);
		}
	}
	return groups;
}
