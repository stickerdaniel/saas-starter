import type { Request as BrowserRequest, Response as BrowserResponse } from '@playwright/test';
import * as Option from 'effect/Option';
import * as Schema from 'effect/Schema';
import { BUILD_IDENTITY_HEADERS, BuildUuid, SourceSha } from '../../src/lib/server/auth-proxy';

const LAYER_HEADERS = [
	'cf-ray',
	'server',
	'content-type',
	'content-length',
	...Object.values(BUILD_IDENTITY_HEADERS)
];
const READ_TIMEOUT_MS = 10_000;
const AUTH_HEALTH_PATH = '/api/auth/ok';

export type ResponseFacts = {
	at: string;
	status: number;
	url: string;
	redirected: boolean;
	headers: string;
	headerNames: string;
};

export type SignUpFailure = {
	email: string;
	response: ResponseFacts;
	body: string;
	identity: string[];
	lastSuccess: ResponseFacts | null;
};

type FetchDocument = (url: URL, init: RequestInit) => Promise<Response>;

function headerFacts(headers: Headers, names: readonly string[]): string {
	return names.map((name) => `${name}=${headers.get(name) ?? '-'}`).join(' ');
}

function headerNames(headers: Headers): string {
	return [...new Set(headers.keys())].sort().join(' ');
}

export function errorFacts(error: unknown): string {
	if (!(error instanceof Error)) return `thrown ${typeof error}`;
	const cause: unknown = error.cause;
	const code =
		typeof cause === 'object' && cause !== null && 'code' in cause && typeof cause.code === 'string'
			? ` cause=${cause.code}`
			: '';
	return `${error.name}: ${error.message}${code}`;
}

export function responseFacts(response: Response, at = new Date()): ResponseFacts {
	const url = URL.parse(response.url);
	return {
		at: at.toISOString(),
		status: response.status,
		url: url ? `${url.origin}${url.pathname}` : '-',
		redirected: response.redirected,
		headers: headerFacts(response.headers, LAYER_HEADERS),
		headerNames: headerNames(response.headers)
	};
}

const isSourceSha = Schema.is(SourceSha);
const isBuildUuid = Schema.is(BuildUuid);

function webOrigin(value: unknown): string | null {
	const url = typeof value === 'string' ? URL.parse(value) : null;
	return url && (url.protocol === 'https:' || url.protocol === 'http:') ? url.origin : null;
}

function field(value: unknown, valid: (value: unknown) => string | null): string {
	return value === undefined ? '-' : (valid(value) ?? 'invalid');
}

const sha = (value: unknown) => (isSourceSha(value) ? value : null);
const uuid = (value: unknown) => (isBuildUuid(value) ? value : null);

function bodyKind(parsed: Option.Option<unknown>): string {
	if (Option.isNone(parsed)) return 'not-json';
	const value = parsed.value;
	if (value === null) return 'json-null';
	return Array.isArray(value) ? 'json-array' : `json-${typeof value}`;
}

function parseJson(text: string): Option.Option<unknown> {
	try {
		return Option.some<unknown>(JSON.parse(text));
	} catch {
		return Option.none();
	}
}

type Body = { object: Record<string, unknown> } | { facts: string };

async function readBody(response: Response): Promise<Body> {
	const bytes = new Uint8Array(await response.arrayBuffer());
	const parsed = parseJson(new TextDecoder().decode(bytes));
	const value = Option.getOrUndefined(parsed);
	if (typeof value === 'object' && value !== null && !Array.isArray(value))
		return { object: { ...value } };
	return {
		facts: `body=${bodyKind(parsed)} ${bytes.byteLength} bytes content-type=${response.headers.get('content-type') ?? '-'}`
	};
}

type Read = { base: string; path: string; headers: Record<string, string> };

async function read(
	{ base, path, headers }: Read,
	fetchDocument: FetchDocument,
	describe: (response: Response) => Promise<string>,
	label = path
): Promise<string> {
	try {
		const url = new URL(path, base);
		const response = await fetchDocument(url, {
			headers,
			cache: 'no-store',
			redirect: 'manual',
			signal: AbortSignal.timeout(READ_TIMEOUT_MS)
		});
		const status = `${label} HTTP ${response.status}`;
		if (response.status >= 300 && response.status < 400) {
			const location = URL.parse(response.headers.get('location') ?? '', url)?.origin ?? '-';
			await response.body?.cancel();
			return `${status} cf-ray=${response.headers.get('cf-ray') ?? '-'} location=${location}`;
		}
		return `${status} ${await describe(response)}`;
	} catch (error) {
		return `${label} read failed: ${errorFacts(error)}`;
	}
}

const cfRay = (response: Response) => `cf-ray=${response.headers.get('cf-ray') ?? '-'}`;

async function describeVersion(response: Response): Promise<string> {
	const body = await readBody(response);
	if ('facts' in body) return `${cfRay(response)} ${body.facts}`;
	return `${cfRay(response)} version=${field(body.object.version, sha)}`;
}

function describeDiscovery(found: (convexSite: string | null) => void) {
	return async (response: Response): Promise<string> => {
		const body = await readBody(response);
		if ('facts' in body) return `${cfRay(response)} ${body.facts}`;
		const { sourceSha, buildUuid, convexUrl, convexSiteUrl } = body.object;
		found(webOrigin(convexSiteUrl));
		return [
			cfRay(response),
			`sourceSha=${field(sourceSha, sha)}`,
			`buildUuid=${field(buildUuid, uuid)}`,
			`convexUrl=${field(convexUrl, webOrigin)}`,
			`convexSiteUrl=${field(convexSiteUrl, webOrigin)}`
		].join(' ');
	};
}

const isHealthyBody = Schema.is(Schema.Struct({ ok: Schema.Literal(true) }));

async function describeHealth(response: Response): Promise<string> {
	const body = await readBody(response);
	const ok = 'object' in body && isHealthyBody(body.object);
	return `${headerFacts(response.headers, LAYER_HEADERS)} ok-body=${ok}`;
}

async function describeUpstream(response: Response): Promise<string> {
	await response.body?.cancel();
	return `header names: ${headerNames(response.headers)}`;
}

export async function readPreviewIdentity(
	siteUrl: string,
	bypassHeaders: Record<string, string>,
	fetchDocument: FetchDocument = fetch
): Promise<string[]> {
	const throughPreview = (path: string): Read => ({ base: siteUrl, path, headers: bypassHeaders });
	let convexSite: string | null = null;
	const discovery = read(
		throughPreview('/.well-known/e2e-config.json'),
		fetchDocument,
		describeDiscovery((origin) => {
			convexSite = origin;
		})
	);
	const upstream = discovery.then((): Promise<string> | string =>
		convexSite
			? read(
					{ base: convexSite, path: AUTH_HEALTH_PATH, headers: {} },
					fetchDocument,
					describeUpstream,
					`${convexSite}${AUTH_HEALTH_PATH}`
				)
			: `Convex ${AUTH_HEALTH_PATH} skipped: the discovery read gave no valid convexSiteUrl`
	);
	return Promise.all([
		read(throughPreview('/_app/version.json'), fetchDocument, describeVersion),
		discovery,
		read(throughPreview(AUTH_HEALTH_PATH), fetchDocument, describeHealth),
		upstream
	]);
}

function formatResponse(facts: ResponseFacts): string {
	return `${facts.at} HTTP ${facts.status} ${facts.url} redirected=${facts.redirected} ${facts.headers}`;
}

export function formatSignUpFailure(failure: SignUpFailure): string {
	return [
		`Sign-up of ${failure.email} failed: HTTP ${failure.response.status} ${failure.body.slice(0, 300)}`,
		`  response: ${formatResponse(failure.response)}`,
		`  response header names: ${failure.response.headerNames}`,
		'  preview identity after the failure:',
		...failure.identity.map((line) => `    ${line}`),
		`  last successful sign-up in this worker: ${
			failure.lastSuccess ? formatResponse(failure.lastSuccess) : 'none'
		}`
	].join('\n');
}

const APP_PATH = /^\/_app\//;
const APP_ENTRY = /^\/_app\/immutable\/entry\/(app\.[^/]+\.js)$/;
const JAVASCRIPT_MIME_TYPES = new Set([
	'application/ecmascript',
	'application/javascript',
	'application/x-ecmascript',
	'application/x-javascript',
	'text/ecmascript',
	'text/javascript',
	'text/javascript1.0',
	'text/javascript1.1',
	'text/javascript1.2',
	'text/javascript1.3',
	'text/javascript1.4',
	'text/javascript1.5',
	'text/jscript',
	'text/livescript',
	'text/x-ecmascript',
	'text/x-javascript'
]);

export function appEntryName(url: string): string | null {
	const path = URL.parse(url)?.pathname ?? '';
	return APP_ENTRY.exec(path)?.[1] ?? null;
}

function appPath(url: string): string | null {
	const path = URL.parse(url)?.pathname;
	return path && APP_PATH.test(path) ? path : null;
}

function isJavaScript(contentType: string | undefined): boolean {
	const [essence = ''] = (contentType ?? '').split(';');
	return JAVASCRIPT_MIME_TYPES.has(essence.trim().toLowerCase());
}

export function suspectAppResponse(
	response: Pick<BrowserResponse, 'url' | 'status' | 'headers'>,
	appEntry: string | null
): string | null {
	const path = appPath(response.url());
	if (!path) return null;
	const status = response.status();
	const headers = response.headers();
	const contentType = headers['content-type'];
	if (status < 400 && !(path.endsWith('.js') && !isJavaScript(contentType))) return null;
	return `HTTP ${status} ${path} content-type=${contentType ?? '-'} cf-ray=${headers['cf-ray'] ?? '-'} entry=${appEntry ?? '-'}`;
}

export function failedAppRequest(
	request: Pick<BrowserRequest, 'url' | 'failure'>,
	appEntry: string | null
): string | null {
	const path = appPath(request.url());
	return path
		? `failed ${request.failure()?.errorText ?? 'unknown'} ${path} entry=${appEntry ?? '-'}`
		: null;
}
