import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mount, tick, unmount, type Component, type ComponentProps } from 'svelte';
import type * as Svelte from 'svelte';
import { ConvexClient } from 'convex/browser';
import { computeAccessibleName } from 'dom-accessibility-api';
import { api } from '@repo/backend/convex/_generated/api.js';
import {
	AI_CHAT_GENERATION_FAILED_NOTICE,
	AI_CHAT_STOPPED_NOTICE
} from '@repo/backend/confect/constants.ts';
import type { DisplayMessage } from '@repo/backend/shared/chat/core/types.ts';
import en from '@repo/product-config/src/i18n/en.json';
import { ChatCore } from '../core/chat-core.svelte.ts';
import { ChatComposer } from './chat-composer.svelte.ts';
import { ChatUIContext } from './chat-context.svelte.ts';
import ChatInputHarness from './test-fixtures/ChatInputHarness.svelte';
import ChatMessagesHarness from './test-fixtures/ChatMessagesHarness.svelte';
import ChatTestProvider from './test-fixtures/ChatTestProvider.svelte';

// Vitest resolves Svelte's server entry by default; use its real client runtime for mounting.
vi.mock('svelte', () =>
	vi.importActual<typeof Svelte>('../../../../node_modules/svelte/src/index-client.js')
);
vi.mock('svelte/reactivity', () => import('./test-fixtures/client-reactivity.ts'));
vi.mock('esm-env', () => ({ BROWSER: true, DEV: true }));
vi.mock('@repo/ui/src/hooks/use-haptic.svelte.ts', () => ({ haptic: { trigger: vi.fn() } }));
// Attachments pull in the KaTeX stylesheet, which Node cannot import; these messages have none.
vi.mock('./ChatAttachments.svelte', () => ({ default: () => {} }));

const SEND = en.chat.aria.send;
const STOP = en.chat.aria.stop;
const COPY = en.aria.copy;
const TRY_AGAIN = en.chat.action.try_again;

let component: ReturnType<typeof mount> | undefined;
let client: ConvexClient;
let core: ChatCore;
let ctx: ChatUIContext;
let coarsePointer: boolean;

function message(
	id: string,
	role: 'user' | 'assistant',
	text: string,
	{ notice, status = 'success' }: { notice?: string; status?: DisplayMessage['status'] } = {}
): DisplayMessage {
	return {
		id,
		_creationTime: 0,
		order: 0,
		role,
		status,
		text,
		parts: text ? [{ type: 'text', text, state: 'done' }] : [],
		metadata: notice && { provider: 'system', providerMetadata: { system: { notice } } },
		displayText: text,
		displayReasoning: '',
		isStreaming: false,
		hasReasoningStream: false
	} as DisplayMessage;
}

const question = message('question', 'user', 'How do invoices work?');
const answer = message('answer', 'assistant', 'Open **Billing**.');

beforeEach(() => {
	localStorage.clear();
	coarsePointer = false;
	vi.stubGlobal(
		'matchMedia',
		vi.fn((query: string) => ({
			matches: query === '(pointer: coarse)' && coarsePointer,
			addEventListener: () => {},
			removeEventListener: () => {}
		}))
	);
	// jsdom has no ResizeObserver, element scrolling or animations.
	vi.stubGlobal(
		'ResizeObserver',
		class {
			observe() {}
			unobserve() {}
			disconnect() {}
		}
	);
	Object.defineProperty(Element.prototype, 'scrollTo', { value: () => {}, configurable: true });
	Object.defineProperty(Element.prototype, 'animate', {
		value: () => ({ cancel: () => {} }),
		configurable: true
	});
	client = new ConvexClient('https://chat-test.convex.cloud', { disabled: true });
	core = new ChatCore({
		threadId: 'thread',
		api: { sendMessage: api.aiChat.messages.sendMessage }
	});
	ctx = new ChatUIContext(core, client, new ChatComposer());
});

afterEach(async () => {
	if (component) await unmount(component);
	component = undefined;
	ctx.dispose();
	await client.close();
	document.body.replaceChildren();
	localStorage.clear();
	Reflect.deleteProperty(Element.prototype, 'scrollTo');
	Reflect.deleteProperty(Element.prototype, 'animate');
	vi.unstubAllGlobals();
});

async function render<Props extends Record<string, unknown>>(
	content: Component<Props>,
	contentProps: Props
) {
	component = mount(ChatTestProvider<Props>, {
		target: document.body,
		props: { client, content, contentProps }
	});
	await tick();
}

const button = (name: string) =>
	[...document.querySelectorAll('button')].find(
		(candidate) => computeAccessibleName(candidate) === name
	);

describe('the Send button while a reply runs', () => {
	const renderInput = (props: Omit<ComponentProps<typeof ChatInputHarness>, 'context'>) =>
		render<ComponentProps<typeof ChatInputHarness>>(ChatInputHarness, { context: ctx, ...props });
	const field = () => document.querySelector('textarea')!;
	const press = (init: KeyboardEventInit) =>
		field().dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, ...init }));

	it('stops the reply and keeps the next message in the field', async () => {
		const onSend = vi.fn();
		const onStop = vi.fn(async () => {});
		await renderInput({ onSend, onStop });
		expect(button(STOP)).toBeUndefined();

		core.setAwaitingStream(true);
		ctx.setInputValue('And the next one');
		await tick();
		button(STOP)!.click();
		await tick();

		expect(onStop).toHaveBeenCalledOnce();
		expect(onSend).not.toHaveBeenCalled();
		expect(field().value).toBe('And the next one');
		expect(document.activeElement).toBe(field());

		core.setAwaitingStream(false);
		await tick();
		expect(button(STOP)).toBeUndefined();
		expect(button(SEND)!.disabled).toBe(false);
	});

	it('accepts one stop at a time', async () => {
		const stopping = Promise.withResolvers<void>();
		const onStop = vi.fn(() => stopping.promise);
		await renderInput({ onStop });
		core.setAwaitingStream(true);
		await tick();

		button(STOP)!.click();
		await tick();
		expect(button(STOP)!.disabled).toBe(true);
		press({ key: 'Escape' });

		expect(onStop).toHaveBeenCalledOnce();
		stopping.resolve();
	});

	it('leaves the on-screen keyboard closed on a touch device', async () => {
		coarsePointer = true;
		await renderInput({ onStop: async () => {} });
		core.setAwaitingStream(true);
		await tick();

		button(STOP)!.click();
		await tick();

		expect(document.activeElement).not.toBe(field());
	});

	it('does not stop the reply that the same double click sent', async () => {
		const onStop = vi.fn(async () => {});
		const onSend = vi.fn(() => core.setAwaitingStream(true));
		await renderInput({ onSend, onStop });
		ctx.setInputValue('Hello');
		await tick();

		button(SEND)!.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));
		await tick();
		button(STOP)!.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 2 }));

		expect(onSend).toHaveBeenCalledOnce();
		expect(onStop).not.toHaveBeenCalled();
	});

	it('stops on Escape in the field', async () => {
		const onStop = vi.fn(async () => {});
		await renderInput({ onStop });
		press({ key: 'Escape' });
		expect(onStop).not.toHaveBeenCalled();

		core.setAwaitingStream(true);
		await tick();
		press({ key: 'Escape', isComposing: true });
		expect(onStop).not.toHaveBeenCalled();

		press({ key: 'Escape' });
		expect(onStop).toHaveBeenCalledOnce();
	});

	it('stays Send on a surface that cannot stop replies', async () => {
		await renderInput({});
		core.setAwaitingStream(true);
		await tick();

		expect(button(STOP)).toBeUndefined();
		expect(button(SEND)!.disabled).toBe(true);
	});
});

describe('the controls below a reply', () => {
	const renderMessages = (
		messages: DisplayMessage[],
		replyActions?: ComponentProps<typeof ChatMessagesHarness>['replyActions']
	) => {
		ctx.setDisplayMessages(messages);
		return render<ComponentProps<typeof ChatMessagesHarness>>(ChatMessagesHarness, {
			context: ctx,
			replyActions
		});
	};
	const failed = message('failed', 'assistant', 'Stored fallback', {
		notice: AI_CHAT_GENERATION_FAILED_NOTICE
	});
	const stopped = (text: string) =>
		message('stopped', 'assistant', text, { notice: AI_CHAT_STOPPED_NOTICE, status: 'failed' });

	it('copies the reply as it was written', async () => {
		const writeText = vi.fn(async () => {});
		vi.stubGlobal('isSecureContext', true);
		vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
		await renderMessages([question, answer], {});

		button(COPY)!.click();

		await vi.waitFor(() => expect(button(en.aria.copied)).toBeDefined());
		expect(writeText).toHaveBeenCalledExactlyOnceWith('Open **Billing**.');
		expect(button(TRY_AGAIN)).toBeUndefined();
	});

	it.each([
		['failed', failed, en.chat.notices.generation_failed, false],
		['was stopped before its first text', stopped(''), en.chat.notices.reply_stopped, false],
		['was stopped later', stopped('Open **Bil'), 'Open', true]
	])('offers Try again when the last reply %s', async (_, reply, shown, copies) => {
		const retry = vi.fn();
		await renderMessages([question, reply], { retry });

		expect(document.body.textContent).toContain(shown);
		expect(button(COPY) !== undefined).toBe(copies);
		button(TRY_AGAIN)!.click();

		expect(retry).toHaveBeenCalledOnce();
	});

	it('says nothing about the stop below the text it kept', async () => {
		await renderMessages([question, stopped('Open **Bil')], {});

		expect(document.body.textContent).not.toContain(en.chat.notices.reply_stopped);
	});

	it('offers Try again only for the last message and only while nothing runs', async () => {
		await renderMessages([question, failed, message('next', 'user', 'Hello?')], { retry: vi.fn() });
		expect(button(TRY_AGAIN)).toBeUndefined();

		ctx.setDisplayMessages([question, failed]);
		await tick();
		expect(button(TRY_AGAIN)).toBeDefined();

		core.setAwaitingStream(true);
		await tick();
		expect(button(TRY_AGAIN)).toBeUndefined();
	});

	it('waits until the reply is complete', async () => {
		await renderMessages([question, { ...answer, status: 'streaming' }], {});

		expect(button(COPY)).toBeUndefined();
	});

	it('stays away on a surface that asks for none', async () => {
		await renderMessages([question, answer, failed]);

		expect(button(COPY)).toBeUndefined();
		expect(button(TRY_AGAIN)).toBeUndefined();
	});
});
