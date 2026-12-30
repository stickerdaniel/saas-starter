import { fileURLToPath } from 'node:url';

const SCRIPT = 'alchemy-state-store';
const VERSION_BINDING = 'ALCHEMY_STATE_STORE_VERSION';
const SUBDOMAIN = 'example';

interface Metadata {
	readonly bindings: ReadonlyArray<{ name: string; text?: string; secret_name?: string }>;
}

async function uploadedMetadata(request: Request): Promise<Metadata> {
	const metadata = (await request.formData()).get('metadata');
	return JSON.parse(typeof metadata === 'string' ? metadata : await metadata!.text());
}

/** A Cloudflare account without a network: its API and, once deployed, the Worker of the state store. */
export function cloudflareAccount() {
	const account = '0'.repeat(32);
	const secrets: Array<{ id: string; name: string; value: string }> = [];
	const writes: string[] = [];
	let hasSecretsStore = false;
	let worker: Metadata | undefined;
	let probed: string | undefined;
	let refused = false;

	const ok = (result: unknown, extra: object = {}) =>
		Response.json({ success: true, errors: [], messages: [], result, ...extra });
	const list = (items: readonly unknown[]) =>
		ok(items, {
			result_info: { page: 1, per_page: 100, count: items.length, total_count: items.length }
		});
	const failed = (status: number, code: number, message: string) =>
		Response.json(
			{ success: false, errors: [{ code, message }], messages: [], result: null },
			{ status }
		);
	const publicSecret = ({ id, name }: { id: string; name: string }) => ({
		id,
		name,
		store_id: 'store',
		status: 'active',
		created: '2026-12-30T00:00:00Z',
		modified: '2026-12-30T00:00:00Z'
	});

	async function api(request: Request, route: string): Promise<Response> {
		const method = request.method;
		if (refused) return failed(403, 9109, 'Unauthorized to access requested resource');
		if (route === 'workers/subdomain/edge-preview') return ok({ token: 'upload' });
		if (route === `workers/scripts/${SCRIPT}/edge-preview`) {
			probed = (await uploadedMetadata(request)).bindings[0]?.secret_name;
			return ok({ preview_token: 'preview' });
		}
		if (method !== 'GET') writes.push(`${method} ${route}`);
		if (route === 'workers/subdomain') return ok({ subdomain: SUBDOMAIN });
		if (route === 'workers/scripts') return list(worker ? [{ id: SCRIPT }] : []);
		if (route === 'workers/durable_objects/namespaces') return list([]);
		if (route === 'secrets_store/stores') {
			if (method === 'POST') hasSecretsStore = true;
			const store = {
				id: 'store',
				name: 'default_secrets_store',
				created: '2026-12-30T00:00:00Z',
				modified: '2026-12-30T00:00:00Z'
			};
			return method === 'POST' ? ok(store) : list(hasSecretsStore ? [store] : []);
		}
		if (route === 'secrets_store/stores/store/secrets') {
			if (method === 'GET') return list(secrets.map(publicSecret));
			const made = ((await request.json()) as Array<{ name: string; value: string }>).map(
				({ name, value }) => ({ id: `secret-${name}`, name, value })
			);
			secrets.push(...made);
			return list(made.map(publicSecret));
		}
		const secret = secrets.find(({ id }) => route === `secrets_store/stores/store/secrets/${id}`);
		if (secret && method === 'GET') return ok(publicSecret(secret));
		if (route === `workers/scripts/${SCRIPT}` && method === 'PUT') {
			worker = await uploadedMetadata(request);
			return ok({ id: SCRIPT, startup_time_ms: 1 });
		}
		if (!worker) return failed(404, 10007, 'This Worker does not exist on your account.');
		if (route === `workers/scripts/${SCRIPT}/settings`) return ok(worker);
		if (route === `workers/scripts/${SCRIPT}/script-settings`) return ok({});
		if (route === `workers/scripts/${SCRIPT}/subdomain`)
			return ok({ enabled: true, previews_enabled: true });
		return failed(400, 7003, `Unexpected ${method} ${route}`);
	}

	function stateStore(request: Request, url: URL): Response {
		if (request.headers.has('cf-workers-preview-token'))
			return new Response(secrets.find(({ name }) => name === probed)?.value);
		if (url.pathname === '/version')
			return Response.json({
				version: Number(worker?.bindings.find(({ name }) => name === VERSION_BINDING)?.text)
			});
		const bearer = request.headers.get('authorization')?.replace('Bearer ', '');
		if (!secrets.some(({ value }) => value === bearer))
			return Response.json({ _tag: 'Unauthorized' }, { status: 401 });
		if (url.pathname === '/state/stacks') return Response.json([]);
		return new Response(null, { status: request.method === 'DELETE' ? 204 : 400 });
	}

	const server = Bun.serve({
		port: 0,
		hostname: '127.0.0.1',
		async fetch(request) {
			const url = new URL(request.headers.get('x-requested-url')!);
			if (url.host === `${SCRIPT}.${SUBDOMAIN}.workers.dev`) return stateStore(request, url);
			return api(request, url.pathname.replace(`/client/v4/accounts/${account}/`, ''));
		}
	});
	return {
		/** Every request that changes the account, without the short-lived previews that read a secret. */
		writes,
		secrets: () => secrets.map(({ name, value }) => `${name}=${value}`),
		refuse: () => {
			refused = true;
		},
		stop: () => server.stop(true),
		env: {
			BUN_OPTIONS: `--preload ${fileURLToPath(import.meta.resolve('./redirect-fetch.ts'))}`,
			TEST_ACCOUNT_URL: server.url.href,
			CLOUDFLARE_API_TOKEN: 'token',
			CLOUDFLARE_ACCOUNT_ID: account
		}
	};
}
