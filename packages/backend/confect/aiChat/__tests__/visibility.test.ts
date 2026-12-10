import { describe, expect, it } from 'vitest';
import { isVisibleAiChatThread } from '../visibility';

describe('isVisibleAiChatThread', () => {
	it('does not count an empty-string preview on its own', () => {
		expect(isVisibleAiChatThread({ lastMessage: '' })).toBe(false);
	});
});
