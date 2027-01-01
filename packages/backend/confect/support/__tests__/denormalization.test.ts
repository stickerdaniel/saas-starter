import { describe, expect, it } from 'vitest';
import {
	buildSupportMessageDenormalization,
	buildSupportSearchText,
	toAgentThreadStatus
} from '../denormalization';

describe('support denormalization helpers', () => {
	it('maps canonical support status to the agent UI status', () => {
		expect(toAgentThreadStatus('open')).toBe('active');
		expect(toAgentThreadStatus('done')).toBe('archived');
	});

	it.each([
		[undefined, 'ada@example.com'],
		['ada@example.com', 'ada@example.com'],
		['Ada.Work@example.com', 'ada@example.com | ada.work@example.com']
	])('builds support search text with the left address %s', (notificationEmail, addresses) => {
		expect(
			buildSupportSearchText({
				title: 'Billing issue',
				summary: 'Unable to upgrade',
				lastMessage: 'Card declined',
				userName: 'Ada',
				userEmail: 'ada@example.com',
				notificationEmail
			})
		).toBe(`billing issue | unable to upgrade | card declined | ada | ${addresses}`);
	});

	it('builds message denormalization fields from the latest message summary', () => {
		const result = buildSupportMessageDenormalization({
			title: 'Support',
			summary: 'Issue summary',
			userName: 'Kai',
			userEmail: 'kai@example.com',
			notificationEmail: undefined,
			latestMessage: {
				text: 'The assistant replied with a concise answer.',
				_creationTime: 1234,
				agentName: 'Kai',
				message: { role: 'assistant' }
			}
		});

		expect(result).toEqual({
			lastMessage: 'The assistant replied with a concise answer.',
			lastMessageAt: 1234,
			lastMessageRole: 'assistant',
			lastAgentName: 'Kai',
			searchText:
				'support | issue summary | the assistant replied with a concise answer. | kai | kai@example.com'
		});
	});

	it('truncates long message previews to the support search limit', () => {
		const result = buildSupportMessageDenormalization({
			notificationEmail: undefined,
			latestMessage: {
				text: 'a'.repeat(600),
				_creationTime: 1234,
				message: { role: 'user' }
			}
		});

		expect(result.lastMessage).toHaveLength(500);
		expect(result.lastMessageAt).toBe(1234);
		expect(result.lastMessageRole).toBe('user');
	});
});
