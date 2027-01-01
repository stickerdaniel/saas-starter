import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../authComponent', () => ({
	authComponent: {
		getAuthUser: vi.fn(),
		safeGetAuthUser: vi.fn().mockResolvedValue({ _id: 'sender' })
	}
}));

vi.mock('../../autumn', () => ({
	checkAndCountUsage: vi.fn().mockResolvedValue('counted'),
	refundUsage: vi.fn().mockResolvedValue('refunded')
}));

vi.mock('../../env', () => {
	class CapabilityConfigurationError extends Error {}
	return {
		CapabilityConfigurationError,
		requireAiConfiguration: vi.fn(() => ({ apiKey: 'configured' })),
		requireBillingConfiguration: vi.fn(() => ({ secretKey: 'configured' }))
	};
});

vi.mock('../agent', () => ({
	aiChatAgent: {
		saveMessage: vi
			.fn()
			.mockResolvedValue({ messageId: 'user_message', message: { _id: 'user_message', order: 0 } }),
		streamText: vi.fn()
	}
}));

vi.mock('../rateLimit', () => ({
	aiChatRateLimiter: { limit: vi.fn() }
}));

vi.mock('../ownership', () => ({
	ownedAiChatThread: vi.fn()
}));

vi.mock('../../files/owners', async () => {
	const Effect = await import('effect/Effect');
	return {
		requireOwnedFiles: vi.fn(() => Effect.succeed([{ type: 'file', data: 'f', mediaType: 'x' }]))
	};
});

vi.mock('@convex-dev/agent', async (importOriginal) => {
	const actual = await importOriginal<Record<string, unknown>>();
	return {
		...actual,
		saveMessages: vi.fn().mockResolvedValue({ messages: [{ _id: 'notice', order: 0 }] }),
		abortStream: vi.fn().mockResolvedValue(false)
	};
});

import * as Effect from 'effect/Effect';
import { aiChatAgent } from '../agent';
import { aiChatRateLimiter } from '../rateLimit';
import { ownedAiChatThread } from '../ownership';
import { createAIResponse, sendMessage } from '../../../convex/aiChat/messages';
import { MAX_MESSAGE_LENGTH } from '../../constants';
import { createJourneyStore } from '../../admin/journey/journeyStore.fixtures';

type Registered = { _handler: (ctx: never, args: never) => Promise<unknown> };

const limitMock = aiChatRateLimiter.limit as unknown as ReturnType<typeof vi.fn>;
const ownedThreadMock = ownedAiChatThread as unknown as ReturnType<typeof vi.fn>;
const streamTextMock = aiChatAgent.streamText as unknown as ReturnType<typeof vi.fn>;

function setup() {
	const store = createJourneyStore();
	const threadRecordId = store.insert('aiChatThreads', {
		threadId: 'thread_1',
		userId: 'sender',
		createdAt: 0,
		isWarm: false
	});
	ownedThreadMock.mockImplementation(() => Effect.sync(() => store.docs('aiChatThreads')[0]));
	const send = (args: { prompt: string; fileIds?: string[] }) =>
		store.mutate(sendMessage as unknown as Registered, { threadId: 'thread_1', ...args });
	const receipts = () => store.docs('aiChatMessageReceipts').map((row) => row.userId);
	return { store, threadRecordId, send, receipts };
}

beforeEach(() => {
	limitMock.mockResolvedValue({ ok: true, retryAfter: 0 });
});

afterEach(() => {
	vi.clearAllMocks();
});

describe('AI chat message receipts', () => {
	it.each([
		['a text message', { prompt: 'hello' }],
		['a message with files', { prompt: '', fileIds: ['file_1', 'file_2'] }]
	])('records exactly one receipt for %s', async (_label, args) => {
		const { store, send, receipts } = setup();

		await send(args);

		expect(receipts()).toEqual(['sender']);
		expect(store.docs('journeyCaptureStarts').map((row) => row.source)).toEqual(['aiChat']);
	});

	it('records nothing for a rejected message', async () => {
		const { send, receipts } = setup();

		await expect(send({ prompt: 'x'.repeat(MAX_MESSAGE_LENGTH + 1) })).rejects.toThrow();

		expect(receipts()).toEqual([]);
	});

	it('records nothing for a rate-limited message', async () => {
		const { send, receipts } = setup();
		limitMock.mockResolvedValue({ ok: false, retryAfter: 1_000 });

		await expect(send({ prompt: 'hello' })).rejects.toThrow();

		expect(receipts()).toEqual([]);
	});

	it('records nothing when the send rolls back after saving', async () => {
		const { store, threadRecordId, send, receipts } = setup();
		store.failWrites(threadRecordId);

		await expect(send({ prompt: 'hello' })).rejects.toThrow();

		expect(receipts()).toEqual([]);
		expect(store.docs('journeyCaptureStarts')).toEqual([]);
	});

	it('keeps the receipt when the AI reply later fails', async () => {
		const { store, send, receipts } = setup();
		await send({ prompt: 'hello' });
		streamTextMock.mockRejectedValue(new Error('provider down'));

		await expect(
			(createAIResponse as unknown as Registered)._handler(
				{
					...store.actionCtx(),
					runMutation: vi.fn(),
					runQuery: vi.fn(),
					runAction: vi.fn(),
					vectorSearch: vi.fn()
				} as never,
				{ threadId: 'thread_1', promptMessageId: 'user_message', userId: 'sender' } as never
			)
		).rejects.toThrow('provider down');

		expect(receipts()).toEqual(['sender']);
	});
});
