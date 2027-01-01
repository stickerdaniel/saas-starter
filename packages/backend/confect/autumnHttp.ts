import { CapabilityConfigurationError, requireBillingConfiguration } from './env';

const AUTUMN_API = 'https://api.useautumn.com/v1';
const REQUEST_TIMEOUT_MS = 8000;
const HEADER_SAFE = /^[\x21-\x7E]+$/;

export type UnavailableCause = 'timeout' | 'network' | 'not_ready' | 'server_error';
export type RejectedCause = 'auth' | 'rate_limited' | 'unexpected_status' | 'bad_response';

export type AutumnResult<A> =
	| { readonly kind: 'ok'; readonly value: A }
	| { readonly kind: 'rejected'; readonly cause: RejectedCause }
	| { readonly kind: 'unavailable'; readonly cause: UnavailableCause }
	| { readonly kind: 'unconfigured' };

type Failure = Exclude<AutumnResult<never>, { kind: 'ok' }>;

const rejected = (cause: RejectedCause) => ({ kind: 'rejected', cause }) as const;
const unavailable = (cause: UnavailableCause) => ({ kind: 'unavailable', cause }) as const;

function classifyStatus(status: number): Failure | null {
	if (status === 202) return unavailable('not_ready');
	if (status >= 200 && status <= 299) return null;
	if (status === 408 || (status >= 500 && status <= 599)) return unavailable('server_error');
	if (status === 401 || status === 403) return rejected('auth');
	if (status === 429) return rejected('rate_limited');
	return rejected('unexpected_status');
}

export async function postAutumn<A>(
	path: '/check' | '/track' | `/customers/${string}`,
	body: Record<string, unknown>,
	decode: (response: Response) => Promise<A | undefined>
): Promise<AutumnResult<A>> {
	let secretKey: string;
	try {
		secretKey = requireBillingConfiguration().secretKey;
	} catch (error) {
		if (error instanceof CapabilityConfigurationError) return { kind: 'unconfigured' };
		throw error;
	}
	if (!HEADER_SAFE.test(secretKey)) return { kind: 'unconfigured' };

	const request = new AbortController();
	const deadline = setTimeout(() => request.abort(), REQUEST_TIMEOUT_MS);
	const transportFailure = () => unavailable(request.signal.aborted ? 'timeout' : 'network');
	try {
		let response: Response;
		try {
			response = await fetch(`${AUTUMN_API}${path}`, {
				method: 'POST',
				headers: {
					Authorization: `Bearer ${secretKey}`,
					'Content-Type': 'application/json',
					'x-api-version': '1.2'
				},
				body: JSON.stringify(body),
				redirect: 'manual',
				signal: request.signal
			});
		} catch {
			return transportFailure();
		}

		const classified = classifyStatus(response.status);
		if (classified) return classified;
		let value: A | undefined;
		try {
			value = await decode(response);
		} catch {
			return transportFailure();
		}
		return value === undefined ? rejected('bad_response') : { kind: 'ok', value };
	} finally {
		clearTimeout(deadline);
		if (!request.signal.aborted) request.abort();
	}
}

export async function readJson(response: Response): Promise<unknown> {
	const text = await response.text();
	try {
		return JSON.parse(text);
	} catch {
		return undefined;
	}
}
