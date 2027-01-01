import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { inspect } from 'node:util';
import { ConvexError } from 'convex/values';
import { getFunctionName } from 'convex/server';
import type { ConvexClient } from 'convex/browser';
import { mount, tick, unmount } from 'svelte';
import type * as Svelte from 'svelte';
import en from '@repo/product-config/src/i18n/en.json';

vi.mock('svelte', () =>
	vi.importActual<typeof Svelte>('../../../../node_modules/svelte/src/index-client.js')
);
vi.mock('esm-env', () => ({ BROWSER: true, DEV: true }));
vi.mock('$app/env', () => ({ browser: true, dev: false }));

const state = vi.hoisted(() => ({
	page: {
		data: {
			lang: 'en',
			capabilitiesResolved: false,
			capabilities: {
				billing: { usable: false, reason: 'unavailable' as const },
				ai: { usable: false, reason: 'unavailable' as const }
			}
		},
		url: new URL('https://example.com/en')
	},
	urlState: { support: '' as '' | 'open', thread: '' },
	auth: { isAuthenticated: false, isVisitor: false, isLoading: false },
	session: null as { user: { id: string; isAnonymous?: boolean } } | null,
	signInVisitor: vi.fn(async () => {}),
	supportUserId: { current: null as string | null },
	endFailedLegacyClaim: vi.fn()
}));

const snapdom = vi.hoisted(() => ({ snapdom: vi.fn() }));

vi.mock('$app/state', () => ({ page: state.page }));
vi.mock('#lib/auth-client.js', () => ({
	authClient: {
		useSession: () => ({
			subscribe: (
				callback: (value: {
					data: { user: { id: string; isAnonymous?: boolean } } | null;
					isPending: false;
				}) => void
			) => {
				callback({ data: state.session, isPending: false });
				return () => {};
			}
		})
	}
}));
vi.mock('#lib/auth/account-auth.svelte.ts', () => ({
	useAuth: () => state.auth
}));
vi.mock('#lib/auth/visitor-session.js', () => ({
	ensureSession: () => (state.session ? Promise.resolve() : state.signInVisitor())
}));
vi.mock('#lib/components/customer-support/use-support-url-state.svelte.ts', () => ({
	useSupportUrlState: () => state.urlState
}));
vi.mock('#lib/components/customer-support/support-user-id.svelte.ts', () => ({
	supportUserId: state.supportUserId,
	clearSupportUserId: () => {
		state.supportUserId.current = null;
	}
}));
vi.mock('#lib/components/customer-support/legacy-claim.svelte.ts', () => ({
	awaitsLegacyClaim: () => false,
	endFailedLegacyClaim: state.endFailedLegacyClaim
}));
vi.mock('#lib/components/customer-support/support-unread-state.svelte.ts', () => ({
	useSupportUnreadState: () => ({ hasUnread: false, count: 0 })
}));
vi.mock('#lib/hooks/use-media.svelte.ts', () => ({
	useMedia: () => ({ sm: false, lg: false, xl: false })
}));
vi.mock('@repo/ui/src/hooks/use-haptic.svelte.ts', () => ({ haptic: { trigger: vi.fn() } }));
vi.mock('svelte-sonner', () => ({ toast: { error: vi.fn() } }));
vi.mock('#lib/monitoring/sentry.js', () => ({ loadSentry: vi.fn() }));
vi.mock('#lib/chat/index.js', () => ({
	ChatAttachmentStore: class ChatAttachmentStore {},
	ChatUIContext: class ChatUIContext {
		dispose() {}
	}
}));
vi.mock('#lib/components/customer-support/feedback-widget.svelte', async () => ({
	default: (
		await import('#lib/components/customer-support/test-fixtures/CapabilityFeedbackWidget.svelte')
	).default
}));
// Konva needs a real canvas; the capture failure happens before any annotation is exported.
vi.mock('#lib/components/customer-support/screenshot-editor/ScreenshotCanvas.svelte', () => ({
	default: () => {}
}));
vi.mock('@zumer/snapdom', () => snapdom);

import ChatTestProvider from '#lib/chat/ui/test-fixtures/ChatTestProvider.svelte';
import CustomerSupport from './customer-support.svelte';
import SupportTicketMigrationBootstrap from './support-ticket-migration-bootstrap.svelte';
import ScreenshotEditor from './screenshot-editor/ScreenshotEditor.svelte';
import { screenshotEditorContext } from './screenshot-editor/screenshot-editor-context.svelte.ts';
import { supportContext } from './support-context.svelte.ts';

let component: ReturnType<typeof mount> | undefined;
let queryResults: Map<string, unknown>;
let publishCapability: ((value: unknown) => void) | undefined;
let publishError: ((error: Error) => void) | undefined;
let client: ConvexClient;

function feedbackLauncher(): HTMLButtonElement {
	return document.querySelector<HTMLButtonElement>(
		`button[aria-label="${en.aria.feedback_open}"], button[aria-label="${en.aria.feedback_close}"]`
	)!;
}

async function mountSupport(): Promise<void> {
	component = mount(ChatTestProvider<Record<string, never>>, {
		target: document.body,
		props: {
			client,
			content: CustomerSupport,
			contentProps: {}
		}
	});
	await tick();
	await vi.waitFor(() => expect(publishCapability).toBeTypeOf('function'));
}

/** Publishes a query result the way the Convex client does: cached locally, then pushed. */
function publishQuery(name: string, publish: (value: unknown) => void, value: unknown): void {
	queryResults.set(name, value);
	publish(value);
}

function mountMigrationBootstrap(): void {
	component = mount(ChatTestProvider<Record<string, never>>, {
		target: document.body,
		props: { client, content: SupportTicketMigrationBootstrap, contentProps: {} }
	});
}

beforeEach(() => {
	queryResults = new Map();
	publishCapability = undefined;
	publishError = undefined;
	state.page.data.capabilitiesResolved = false;
	state.urlState.support = '';
	state.urlState.thread = '';
	state.auth.isAuthenticated = false;
	state.auth.isVisitor = false;
	state.signInVisitor.mockClear();
	state.endFailedLegacyClaim.mockClear();
	state.session = null;
	state.supportUserId.current = null;
	const onUpdate = vi.fn((reference, _args, onValue, onError) => {
		if (getFunctionName(reference) === 'capabilities:getUsability') {
			publishCapability = onValue;
			publishError = onError;
		}
		return () => {};
	});
	client = {
		disabled: false,
		closed: false,
		client: { localQueryResult: (name: string) => queryResults.get(name) },
		onUpdate,
		mutation: vi.fn(),
		query: vi.fn()
	} as unknown as ConvexClient;
	vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(async () => {
	if (component) await unmount(component);
	component = undefined;
	document.body.replaceChildren();
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

describe('customer support capability lifecycle', () => {
	it('keeps every message entry closed through a client query error, then enables human support', async () => {
		state.urlState.support = 'open';
		await mountSupport();

		expect(feedbackLauncher().disabled).toBe(true);
		expect(document.querySelector('[data-testid="support-message-send"]')).toBeNull();

		publishError!(new Error('temporary capability failure'));
		await tick();
		expect(feedbackLauncher().disabled).toBe(true);
		expect(document.querySelector('[data-testid="support-message-send"]')).toBeNull();

		publishQuery('capabilities:getUsability', publishCapability!, {
			billing: { usable: false, reason: 'unavailable' },
			ai: { usable: false, reason: 'unavailable' }
		});
		await tick();

		expect(feedbackLauncher().disabled).toBe(false);
		await vi.dynamicImportSettled();
		expect(document.querySelector('[data-testid="support-message-send"]')).not.toBeNull();
		expect(document.body.textContent).not.toContain(en.support.chatbar.disclosure);
	});

	it('opens the widget for a signed-out visitor without starting a session', async () => {
		state.urlState.support = 'open';
		await mountSupport();
		publishQuery('capabilities:getUsability', publishCapability!, {
			billing: { usable: false, reason: 'unavailable' },
			ai: { usable: false, reason: 'unavailable' }
		});
		await vi.dynamicImportSettled();
		expect(document.querySelector('[data-testid="support-message-send"]')).not.toBeNull();

		expect(state.signInVisitor).not.toHaveBeenCalled();
	});

	it('enables the AI disclosure and reply lock together after capability recovery', async () => {
		const setContext = vi.spyOn(supportContext, 'set');
		await mountSupport();
		const thread = setContext.mock.calls[0]![0].conversation;

		expect(feedbackLauncher().disabled).toBe(true);
		expect(thread.awaitsAgentReply).toBe(false);
		expect(document.body.textContent).not.toContain(en.support.chatbar.disclosure);

		publishQuery('capabilities:getUsability', publishCapability!, {
			billing: { usable: false, reason: 'unavailable' },
			ai: { usable: true }
		});
		await tick();

		expect(feedbackLauncher().disabled).toBe(false);
		expect(document.body.textContent).toContain(en.support.chatbar.disclosure);
		expect(thread.awaitsAgentReply).toBe(true);
		thread.setSending(true);
		await expect(thread.sendMessage(null as never, 'Second message')).rejects.toMatchObject({
			code: 'send_in_progress'
		});
	});
});

describe('legacy support id', () => {
	const VISITOR = { user: { id: 'visitor-1', isAnonymous: true } };
	const mutations = () =>
		vi
			.mocked(client.mutation)
			.mock.calls.map(([reference, args]) => [getFunctionName(reference), args]);

	it('signs in as a visitor when the browser holds a legacy id and no session', async () => {
		state.supportUserId.current = 'anon_visitor';
		mountMigrationBootstrap();

		await vi.waitFor(() => expect(state.signInVisitor).toHaveBeenCalledOnce());
		expect(mutations()).toEqual([]);
	});

	it('claims the legacy threads for the visitor session once, then forgets the id', async () => {
		state.auth.isVisitor = true;
		state.session = VISITOR;
		state.supportUserId.current = 'anon_visitor';
		vi.mocked(client.mutation).mockResolvedValue({ migratedCount: 1 });
		mountMigrationBootstrap();

		await vi.waitFor(() => expect(state.supportUserId.current).toBeNull());
		expect(mutations()).toEqual([
			['support/migration:claimLegacyThreads', { legacyUserId: 'anon_visitor' }]
		]);
		expect(state.signInVisitor).not.toHaveBeenCalled();
	});

	it('forgets a legacy id the server refuses', async () => {
		state.auth.isVisitor = true;
		state.session = VISITOR;
		state.supportUserId.current = 'anon_visitor';
		vi.mocked(client.mutation).mockRejectedValue(
			new ConvexError({ code: 'SUPPORT_ANONYMOUS_USER_INVALID' })
		);
		mountMigrationBootstrap();

		await vi.waitFor(() => expect(state.supportUserId.current).toBeNull());
	});

	it('keeps a legacy id after a failed claim and stops waiting for it', async () => {
		state.auth.isVisitor = true;
		state.session = VISITOR;
		state.supportUserId.current = 'anon_visitor';
		vi.mocked(client.mutation).mockRejectedValue(new Error('offline'));
		mountMigrationBootstrap();

		await vi.waitFor(() => expect(state.endFailedLegacyClaim).toHaveBeenCalledOnce());
		expect(state.supportUserId.current).toBe('anon_visitor');
	});

	it('claims the legacy threads for an account session, then forgets the id', async () => {
		state.auth.isAuthenticated = true;
		state.session = { user: { id: 'user-1' } };
		state.supportUserId.current = 'anon_visitor';
		vi.mocked(client.mutation).mockResolvedValue({ migratedCount: 1 });
		mountMigrationBootstrap();

		await vi.waitFor(() => expect(state.supportUserId.current).toBeNull());
		expect(mutations()).toEqual([
			['support/migration:claimLegacyThreads', { legacyUserId: 'anon_visitor' }]
		]);
		expect(state.signInVisitor).not.toHaveBeenCalled();
	});
});

describe('a support link of a conversation from elsewhere', () => {
	const openLink = async () => {
		const setContext = vi.spyOn(supportContext, 'set');
		state.urlState.support = 'open';
		state.urlState.thread = 'thread-from-link';
		await mountSupport();
		return setContext.mock.calls[0]![0].navigation;
	};
	const signInVisitor = () => {
		state.auth.isVisitor = true;
		state.session = { user: { id: 'visitor-1', isAnonymous: true } };
	};

	beforeEach(() => {
		vi.spyOn(console, 'warn').mockImplementation(() => {});
	});

	it.each(['SUPPORT_THREAD_NOT_FOUND', 'SUPPORT_THREAD_FORBIDDEN'])(
		'is refused on the overview when the backend answers %s',
		async (code) => {
			signInVisitor();
			vi.mocked(client.query).mockRejectedValue(new ConvexError({ code }));
			const navigation = await openLink();

			await vi.waitFor(() => expect(navigation.linkRefused).toBe(true));
			expect(navigation.currentView).toBe('overview');
			expect(state.urlState.thread).toBe('');
		}
	);

	it('is refused for a browser without a session', async () => {
		const navigation = await openLink();

		await vi.waitFor(() => expect(navigation.linkRefused).toBe(true));
		expect(client.query).not.toHaveBeenCalled();
	});

	it('is not refused when the answer never came', async () => {
		signInVisitor();
		vi.mocked(client.query).mockRejectedValue(new Error('offline'));
		const navigation = await openLink();

		await vi.waitFor(() => expect(state.urlState.thread).toBe(''));
		expect(navigation.linkRefused).toBe(false);
	});
});

describe('customer support diagnostics', () => {
	// Carried by every rejected operation below; no console argument may reveal it.
	const secret = 'provider-secret-5a';
	let consoleOutput: () => string;

	beforeEach(() => {
		const spies = (['error', 'warn', 'info', 'log', 'debug'] as const).map((method) =>
			vi.spyOn(console, method).mockImplementation(() => {})
		);
		consoleOutput = () =>
			inspect(
				spies.map((spy) => spy.mock.calls),
				{ depth: null }
			);
	});

	it('drops an unresolvable thread link with a fixed warning', async () => {
		state.auth.isVisitor = true;
		state.session = { user: { id: 'visitor-1', isAnonymous: true } };
		state.urlState.thread = 'thread-from-link';
		vi.mocked(client.query).mockRejectedValue(new Error(secret));
		await mountSupport();

		await vi.waitFor(() => expect(state.urlState.thread).toBe(''));
		expect(getFunctionName(vi.mocked(client.query).mock.calls[0]![0])).toBe(
			'support/threads:getThread'
		);
		expect(console.warn).toHaveBeenCalledExactlyOnceWith(
			'[CustomerSupport.resolveThreadUrl] Invalid'
		);
		expect(consoleOutput()).not.toContain(secret);
	});

	it('keeps the legacy id after a failed claim', async () => {
		state.auth.isVisitor = true;
		state.session = { user: { id: 'visitor-1', isAnonymous: true } };
		state.supportUserId.current = 'anon_visitor';
		vi.mocked(client.mutation).mockRejectedValue(new Error(secret));
		mountMigrationBootstrap();

		await vi.waitFor(() =>
			expect(console.error).toHaveBeenCalledExactlyOnceWith(
				'[SupportMigration.claimLegacyThreads] Failed'
			)
		);
		expect(state.supportUserId.current).toBe('anon_visitor');
		expect(consoleOutput()).not.toContain(secret);
	});

	describe('screenshot editor', () => {
		const onCaptureError = vi.fn();
		let editor: ReturnType<typeof screenshotEditorContext.get>;

		beforeEach(async () => {
			// jsdom has no ResizeObserver; palette geometry is outside this capture-failure test.
			vi.stubGlobal(
				'ResizeObserver',
				class {
					observe() {}
					unobserve() {}
					disconnect() {}
				}
			);
			onCaptureError.mockReset();
			snapdom.snapdom.mockReset();
			const setEditor = vi.spyOn(screenshotEditorContext, 'set');
			component = mount(ChatTestProvider<{ onCaptureError: (error: unknown) => void }>, {
				target: document.body,
				props: { client, content: ScreenshotEditor, contentProps: { onCaptureError } }
			});
			await tick();
			editor = setEditor.mock.results[0]!.value;
		});

		it('hands a failed capture to its owner without logging the error', async () => {
			const captureError = new Error(secret);
			snapdom.snapdom.mockRejectedValue(captureError);
			editor.addShape(editor.createRectShape(10, 10));
			await tick();
			const save = document.querySelector<HTMLButtonElement>(
				`button[aria-label="${en.support.screenshot.next}"]`
			)!;

			save.click();

			await vi.waitFor(() => expect(onCaptureError).toHaveBeenCalledExactlyOnceWith(captureError));
			expect(console.error).toHaveBeenCalledExactlyOnceWith('[ScreenshotEditor.capture] Failed');
			await tick();
			expect(save.disabled).toBe(false);
			expect(consoleOutput()).not.toContain(secret);
		});
	});
});
