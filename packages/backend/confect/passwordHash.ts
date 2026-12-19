import { constantTimeEqual } from 'better-auth/crypto';
import { scrypt } from 'hash-wasm';

/**
 * Better Auth's default scrypt hash and verify, computed in WebAssembly.
 *
 * The parameters and the `salt:key` hex format match `better-auth/crypto`, so
 * stored hashes keep verifying both ways. The pure JavaScript default needs
 * about 15 s of CPU per hash in the Convex runtime; this one needs a fraction
 * of a second.
 */
const derive = (password: string, salt: string) =>
	scrypt({
		password: password.normalize('NFKC'),
		salt,
		costFactor: 16384,
		blockSize: 16,
		parallelism: 1,
		hashLength: 64,
		outputType: 'hex'
	});

const randomSalt = () =>
	Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) =>
		byte.toString(16).padStart(2, '0')
	).join('');

export async function hashPassword(password: string): Promise<string> {
	const salt = randomSalt();
	return `${salt}:${await derive(password, salt)}`;
}

export async function verifyPassword({
	hash,
	password
}: {
	hash: string;
	password: string;
}): Promise<boolean> {
	const [salt, key] = hash.split(':');
	if (!salt || !key) throw new Error('Invalid password hash');
	return constantTimeEqual(await derive(password, salt), key);
}
