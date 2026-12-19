import * as defaults from 'better-auth/crypto';
import { describe, expect, it } from 'vitest';
import { hashPassword, verifyPassword } from './passwordHash';

const password = 'correct horse battery staple u\u0308';

describe('password hash', () => {
	it('verifies a hash that Better Auth stored with its default', async () => {
		const hash = await defaults.hashPassword(password);
		await expect(verifyPassword({ hash, password })).resolves.toBe(true);
		await expect(verifyPassword({ hash, password: `${password}!` })).resolves.toBe(false);
	});

	it('stores a hash that Better Auth verifies with its default', async () => {
		const hash = await hashPassword(password);
		await expect(defaults.verifyPassword({ hash, password })).resolves.toBe(true);
		await expect(defaults.verifyPassword({ hash, password: `${password}!` })).resolves.toBe(false);
	});
});
