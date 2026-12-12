import type { ComponentProps } from 'svelte';
import type ChatInput from '#lib/chat/ui/ChatInput.svelte';
import { describe, expectTypeOf, it } from 'vitest';
import type SidebarProvider from '@repo/ui/testing/src/components/ui/sidebar/sidebar-provider.svelte';

describe('first-party boundary compile-time contracts', () => {
	it('refuses a composer without a dispatch', () => {
		// Submitting empties the composer and settles the send as accepted, so a
		// missing dispatch would drop the message.
		expectTypeOf<Omit<ComponentProps<typeof ChatInput>, 'onSend'>>().not.toExtend<
			ComponentProps<typeof ChatInput>
		>();
	});

	it('refuses a sidebar provider without a navigation registration', () => {
		expectTypeOf<Omit<ComponentProps<typeof SidebarProvider>, 'afterNavigate'>>().not.toExtend<
			ComponentProps<typeof SidebarProvider>
		>();
	});
});
