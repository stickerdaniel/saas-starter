import { describe, expect, it } from 'vitest';
import { readableClientName } from './client-name';

describe('readableClientName', () => {
	it.each([
		['ChatGPT', 'ChatGPT'],
		['  Claude \n\t Code  ', 'Claude Code'],
		['\u202Eevil\u2066 app\u0007\u200B', 'evil app'],
		['Chat\u200BGPT', 'Chat GPT'],
		['微信\u3164', '微信'],
		['Claude\u2800\u2800 Code\u2800', 'Claude Code'],
		['Fox 🦊', 'Fox 🦊']
	])('shows %j as %j', (registered, shown) => {
		expect(readableClientName(registered)).toBe(shown);
	});

	it.each([null, undefined, '', ' \u200B\u202E ', '\u3164\u115F', '\u2800', '🦊 …'])(
		'has no name for %j',
		(registered) => {
			expect(readableClientName(registered)).toBeNull();
		}
	);
});
