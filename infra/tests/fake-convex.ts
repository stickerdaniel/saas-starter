export interface FakeConvex {
	readonly url: string;
	readonly requests: Array<{ path: string; body: unknown }>;
	stop(): void;
}

export const fakeConvex = (
	answer: (path: string, body: unknown) => { status: number; body: unknown }
): FakeConvex => {
	const requests: Array<{ path: string; body: unknown }> = [];
	const server = Bun.serve({
		hostname: '127.0.0.1',
		port: 0,
		async fetch(req) {
			const path = new URL(req.url).pathname;
			const text = await req.text();
			const body = text === '' ? undefined : JSON.parse(text);
			requests.push({ path, body });
			const reply = answer(path, body);
			return Response.json(reply.body, { status: reply.status });
		}
	});
	return { url: `http://127.0.0.1:${server.port}`, requests, stop: () => server.stop(true) };
};
