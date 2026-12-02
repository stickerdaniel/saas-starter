import type { Request as BrowserRequest, Response as BrowserResponse } from '@playwright/test';
import * as Option from 'effect/Option';
import * as Schema from 'effect/Schema';
import { BUILD_IDENTITY_HEADERS, BuildUuid, SourceSha } from '../../src/lib/server/auth-proxy';

const READ_TIMEOUT_MS = 10_000;
const UPPER_SNAKE = /^[A-Z][A-Z0-9_]{1,63}$/;
const IDENTIFIER = /^[A-Za-z][A-Za-z0-9]{0,63}$/;
const MIME_ESSENCE =
	/^(?:application|audio|font|image|message|model|multipart|text|video)\/[a-z0-9!#$&^_.+-]{1,96}$/;

type Form = (value: string) => string | null;

const isSourceSha = Schema.is(SourceSha);
const isBuildUuid = Schema.is(BuildUuid);
const matching =
	(pattern: RegExp): Form =>
	(value) =>
		pattern.test(value) ? value : null;
const sha: Form = (value) => (isSourceSha(value) ? value : null);
const uuid: Form = (value) => (isBuildUuid(value) ? value : null);

function mimeEssence(value: string): string | null {
	const [essence = ''] = value.split(';');
	const normalized = essence.trim().toLowerCase();
	return MIME_ESSENCE.test(normalized) ? normalized : null;
}

const HEADER_FORMS = new Map<string, Form>([
	['cf-ray', matching(/^[0-9a-f]{16}-[A-Z]{3}$/)],
	['server', matching(/^[\w./-]{1,32}$/)],
	['content-type', mimeEssence],
	['content-length', matching(/^\d{1,15}$/)],
	[BUILD_IDENTITY_HEADERS.sourceSha, sha],
	[BUILD_IDENTITY_HEADERS.buildUuid, uuid],
	[BUILD_IDENTITY_HEADERS.authUpstream, matching(/^[a-z0-9.-]{1,253}(?::\d{1,5})?$/i)]
]);

function headerFact(name: string, value: string | null | undefined): string {
	if (value === null || value === undefined) return `${name}=-`;
	return `${name}=${HEADER_FORMS.get(name)?.(value) ?? 'invalid'}`;
}

function headerFacts(
	read: (name: string) => string | null | undefined,
	names: Iterable<string> = HEADER_FORMS.keys()
): string {
	return [...names].map((name) => headerFact(name, read(name))).join(' ');
}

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
	secrets: readonly string[];
};

type FetchDocument = (url: URL, init: RequestInit) => Promise<Response>;

function errorFacts(error: unknown): string {
	if (!(error instanceof Error)) return `thrown ${typeof error}`;
	const name = IDENTIFIER.test(error.name) ? error.name : 'invalid';
	const cause: unknown = error.cause;
	const code =
		typeof cause === 'object' &&
		cause !== null &&
		'code' in cause &&
		typeof cause.code === 'string' &&
		UPPER_SNAKE.test(cause.code)
			? ` cause=${cause.code}`
			: '';
	return `${name}${code}`;
}

export function responseFacts(response: Response, at = new Date()): ResponseFacts {
	const url = URL.parse(response.url);
	return {
		at: at.toISOString(),
		status: response.status,
		url: url ? `${url.origin}${url.pathname}` : '-',
		redirected: response.redirected,
		headers: headerFacts((name) => response.headers.get(name)),
		headerNames: [...new Set(response.headers.keys())].sort().join(' ')
	};
}

function parseJson(text: string): Option.Option<unknown> {
	try {
		return Option.some<unknown>(JSON.parse(text));
	} catch {
		return Option.none();
	}
}

type Body = { object: Record<string, unknown> | null; shape: string };

async function readBody(response: Response): Promise<Body> {
	const bytes = new Uint8Array(await response.arrayBuffer());
	const parsed = parseJson(new TextDecoder().decode(bytes));
	const value = Option.getOrUndefined(parsed);
	const kind = bytes.byteLength === 0 ? 'empty' : Option.isSome(parsed) ? 'json' : 'not-json';
	return {
		object:
			typeof value === 'object' && value !== null && !Array.isArray(value) ? { ...value } : null,
		shape: `body=${kind} ${bytes.byteLength} bytes ${headerFact('content-type', response.headers.get('content-type'))}`
	};
}

export async function signUpBodyFacts(response: Response): Promise<string> {
	try {
		const { object, shape } = await readBody(response);
		const code = object?.code;
		return typeof code === 'string' && UPPER_SNAKE.test(code) ? `code=${code}` : shape;
	} catch (error) {
		return `body unreadable: ${errorFacts(error)}`;
	}
}

function webOrigin(value: string): string | null {
	const url = URL.parse(value);
	return url && (url.protocol === 'https:' || url.protocol === 'http:') ? url.origin : null;
}

function field(value: unknown, form: Form): string {
	if (value === undefined) return '-';
	return (typeof value === 'string' && form(value)) || 'invalid';
}

async function read(
	base: string,
	path: string,
	headers: Record<string, string>,
	fetchDocument: FetchDocument,
	describe: (response: Response) => Promise<string>
): Promise<string> {
	try {
		const url = new URL(path, base);
		const response = await fetchDocument(url, {
			headers,
			cache: 'no-store',
			redirect: 'manual',
			signal: AbortSignal.timeout(READ_TIMEOUT_MS)
		});
		const status = `${path} HTTP ${response.status}`;
		if (response.status >= 300 && response.status < 400) {
			const location = response.headers.get('location');
			await response.body?.cancel();
			const origin = location === null ? '-' : (URL.parse(location, url)?.origin ?? 'invalid');
			return `${status} ${headerFact('cf-ray', response.headers.get('cf-ray'))} location=${origin}`;
		}
		return `${status} ${await describe(response)}`;
	} catch (error) {
		return `${path} read failed: ${errorFacts(error)}`;
	}
}

const cfRay = (response: Response) => headerFact('cf-ray', response.headers.get('cf-ray'));
const version: Form = (value) => (value === 'dev' ? value : sha(value));

async function describeVersion(response: Response): Promise<string> {
	const { object, shape } = await readBody(response);
	return `${cfRay(response)} ${object ? `version=${field(object.version, version)}` : shape}`;
}

async function describeDiscovery(response: Response): Promise<string> {
	const { object, shape } = await readBody(response);
	if (!object) return `${cfRay(response)} ${shape}`;
	return [
		cfRay(response),
		`sourceSha=${field(object.sourceSha, sha)}`,
		`buildUuid=${field(object.buildUuid, uuid)}`,
		`convexUrl=${field(object.convexUrl, webOrigin)}`,
		`convexSiteUrl=${field(object.convexSiteUrl, webOrigin)}`
	].join(' ');
}

const isHealthyBody = Schema.is(Schema.Struct({ ok: Schema.Literal(true) }));

async function describeHealth(response: Response): Promise<string> {
	const { object } = await readBody(response);
	return `${headerFacts((name) => response.headers.get(name))} ok-body=${isHealthyBody(object)}`;
}

export function readPreviewIdentity(
	siteUrl: string,
	bypassHeaders: Record<string, string>,
	fetchDocument: FetchDocument = fetch
): Promise<string[]> {
	return Promise.all(
		(
			[
				['/_app/version.json', describeVersion],
				['/.well-known/e2e-config.json', describeDiscovery],
				['/api/auth/ok', describeHealth]
			] as const
		).map(([path, describe]) => read(siteUrl, path, bypassHeaders, fetchDocument, describe))
	);
}

function formatResponse(facts: ResponseFacts): string {
	return `${facts.at} HTTP ${facts.status} ${facts.url} redirected=${facts.redirected} ${facts.headers}`;
}

const URI_ESCAPES = /(?:%[0-9a-f]{2})+/gi;
const FIELD_NAME = /^[\w-]+=/;

function unescaped(escapes: string): string {
	const bytes = escapes
		.split('%')
		.slice(1)
		.map((hex) => Number.parseInt(hex, 16));
	return new TextDecoder().decode(Uint8Array.from(bytes));
}

function spellings(text: string): string[] {
	return [text, text.replace(URI_ESCAPES, unescaped)].map((spelling) =>
		spelling.replace(/[A-Z]+/g, (letters) => letters.toLowerCase())
	);
}

function withoutSecrets(text: string, secrets: readonly string[]): string {
	const parts = secrets
		.flatMap(spellings)
		.flatMap((value) => value.split(/\s+/))
		.filter((part) => part !== '');
	return text.replace(/\S+/g, (word) =>
		spellings(word).some((spelling) => parts.some((part) => spelling.includes(part)))
			? `${FIELD_NAME.exec(word)?.[0] ?? ''}[redacted]`
			: word
	);
}

export function formatSignUpFailure(failure: SignUpFailure): string {
	const message = [
		`Sign-up of ${failure.email} failed: HTTP ${failure.response.status} ${failure.body}`,
		`  response: ${formatResponse(failure.response)}`,
		`  response header names: ${failure.response.headerNames}`,
		'  preview identity after the failure:',
		...failure.identity.map((line) => `    ${line}`),
		`  last successful sign-up in this worker: ${
			failure.lastSuccess ? formatResponse(failure.lastSuccess) : 'none'
		}`
	].join('\n');
	return withoutSecrets(message, failure.secrets);
}

const APP_PATH = /^\/_app\//;
const APP_ENTRY = /^\/_app\/immutable\/entry\/(app\.[\w-]+\.js)$/;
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

export function suspectAppResponse(
	response: Pick<BrowserResponse, 'url' | 'status' | 'headers'>
): string | null {
	const path = appPath(response.url());
	if (!path) return null;
	const status = response.status();
	const headers = response.headers();
	const contentType = headers['content-type'];
	const javascript = JAVASCRIPT_MIME_TYPES.has(mimeEssence(contentType ?? '') ?? '');
	if (status < 400 && (javascript || !path.endsWith('.js'))) return null;
	return `HTTP ${status} ${path} ${headerFacts((name) => headers[name], ['content-type', 'cf-ray'])}`;
}

export function failedAppRequest(request: Pick<BrowserRequest, 'url' | 'failure'>): string | null {
	const path = appPath(request.url());
	return path ? `failed ${request.failure()?.errorText ?? 'unknown'} ${path}` : null;
}

export function formatAppRequests(
	failures: readonly string[],
	entries: Iterable<string>,
	secrets: readonly string[]
): string {
	const names = [...entries].join(' ');
	return withoutSecrets(
		[...failures, `app entries requested: ${names || 'none'}`].join('\n'),
		secrets
	);
}
