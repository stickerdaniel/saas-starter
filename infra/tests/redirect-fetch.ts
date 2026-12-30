const account = process.env.TEST_ACCOUNT_URL;
if (!account) throw new Error('TEST_ACCOUNT_URL is not set.');
const send = globalThis.fetch;

globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
	const request = new Request(input, init);
	const headers = new Headers(request.headers);
	headers.set('x-requested-url', request.url);
	const body = request.body === null ? undefined : await request.arrayBuffer();
	return send(account, { method: request.method, headers, body });
}) as typeof fetch;
