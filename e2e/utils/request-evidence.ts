import { BUILD_IDENTITY_HEADERS } from '../../src/lib/server/auth-proxy';

const LAYER_HEADERS = [
	'cf-ray',
	'server',
	'content-type',
	'content-length',
	...Object.values(BUILD_IDENTITY_HEADERS)
];

const IDENTITY_DOCUMENTS = ['/_app/version.json', '/.well-known/e2e-config.json'];
const IDENTITY_FIELDS = [
	'version',
	'sourceSha',
	'buildUuid',
	'convexUrl',
	'convexSiteUrl',
	'generatedAt'
];
const IDENTITY_READ_TIMEOUT_MS = 10_000;

/** Who answered a request: where it ended up and the headers that name a layer. */
export type ResponseFacts = {
	at: string;
	status: number;
	url: string;
	redirected: boolean;
	headers: string;
};

/** One read of a preview identity document. */
export type IdentityRead = { path: string } & (
	{ status: number; cfRay: string; body: string } | { error: string }
);

type FetchDocument = (url: URL, init: RequestInit) => Promise<Response>;

export type SignUpFailure = {
	email: string;
	response: ResponseFacts;
	body: string;
	identity: IdentityRead[];
	lastSuccess: ResponseFacts | null;
};

function headerFacts(headers: Headers, names: readonly string[]): string {
	return names.map((name) => `${name}=${headers.get(name) ?? '-'}`).join(' ');
}

function errorText(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

export function responseFacts(response: Response, at = new Date()): ResponseFacts {
	const url = URL.parse(response.url);
	return {
		at: at.toISOString(),
		status: response.status,
		url: url ? `${url.origin}${url.pathname}` : '-',
		redirected: response.redirected,
		headers: headerFacts(response.headers, LAYER_HEADERS)
	};
}

function identityBody(text: string): string {
	try {
		const parsed: unknown = JSON.parse(text);
		if (typeof parsed !== 'object' || parsed === null) return JSON.stringify(parsed);
		return JSON.stringify(
			Object.fromEntries(
				Object.entries(parsed).filter(
					([key, value]) => IDENTITY_FIELDS.includes(key) && typeof value === 'string'
				)
			)
		);
	} catch {
		return `not JSON: ${JSON.stringify(text.slice(0, 120))}`;
	}
}

async function readIdentityDocument(
	siteUrl: string,
	path: string,
	headers: Record<string, string>,
	fetchDocument: FetchDocument
): Promise<IdentityRead> {
	try {
		const response = await fetchDocument(new URL(path, siteUrl), {
			headers,
			cache: 'no-store',
			signal: AbortSignal.timeout(IDENTITY_READ_TIMEOUT_MS)
		});
		return {
			path,
			status: response.status,
			cfRay: response.headers.get('cf-ray') ?? '-',
			body: identityBody(await response.text())
		};
	} catch (error) {
		return { path, error: errorText(error) };
	}
}

/**
 * Reads `/_app/version.json` and the discovery document through the origin and
 * headers the failed request used. A read that fails becomes part of the record.
 */
export function readPreviewIdentity(
	siteUrl: string,
	headers: Record<string, string>,
	fetchDocument: FetchDocument = fetch
): Promise<IdentityRead[]> {
	return Promise.all(
		IDENTITY_DOCUMENTS.map((path) => readIdentityDocument(siteUrl, path, headers, fetchDocument))
	);
}

function formatResponse(facts: ResponseFacts): string {
	return `${facts.at} HTTP ${facts.status} ${facts.url} redirected=${facts.redirected} ${facts.headers}`;
}

function formatIdentityRead(read: IdentityRead): string {
	return 'error' in read
		? `${read.path} read failed: ${read.error}`
		: `${read.path} HTTP ${read.status} cf-ray=${read.cfRay} ${read.body}`;
}

export function formatSignUpFailure(failure: SignUpFailure): string {
	return [
		`Sign-up of ${failure.email} failed: HTTP ${failure.response.status} ${failure.body.slice(0, 300)}`,
		`  response: ${formatResponse(failure.response)}`,
		'  preview identity after the failure:',
		...failure.identity.map((read) => `    ${formatIdentityRead(read)}`),
		`  last successful sign-up in this worker: ${
			failure.lastSuccess ? formatResponse(failure.lastSuccess) : 'none'
		}`
	].join('\n');
}

const APP_PATH = /^\/_app\//;
const APP_ENTRY = /^\/_app\/immutable\/entry\/(app\.[^/]+\.js)$/;

/** The SvelteKit app entry file a request loads, such as `app.DmCEZj0N.js`. */
export function appEntryName(url: string): string | null {
	const path = URL.parse(url)?.pathname ?? '';
	return APP_ENTRY.exec(path)?.[1] ?? null;
}

function appPath(url: string): string | null {
	const path = URL.parse(url)?.pathname;
	return path && APP_PATH.test(path) ? path : null;
}

/**
 * A line for an `/_app/` response that cannot have served the client: an
 * error status, or a `.js` file served as something other than JavaScript.
 */
export function suspectAppResponse(
	url: string,
	status: number,
	headers: Headers,
	appEntry: string | null
): string | null {
	const path = appPath(url);
	if (!path) return null;
	const contentType = headers.get('content-type') ?? '';
	const notJavaScript = path.endsWith('.js') && !/javascript/i.test(contentType);
	if (status < 400 && !notJavaScript) return null;
	return `HTTP ${status} ${path} ${headerFacts(headers, ['content-type', 'cf-ray'])} entry=${appEntry ?? '-'}`;
}

/** A line for an `/_app/` request that got no response at all. */
export function failedAppRequest(
	url: string,
	failure: string,
	appEntry: string | null
): string | null {
	const path = appPath(url);
	return path ? `failed ${failure} ${path} entry=${appEntry ?? '-'}` : null;
}
