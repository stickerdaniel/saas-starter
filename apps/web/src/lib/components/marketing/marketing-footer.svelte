<script lang="ts">
	import { T } from '@tolgee/svelte';
	import { localizedHref } from '#lib/utils/i18n.js';
	import { resolve } from '$app/paths';
	import Button from '@repo/ui/src/components/ui/button/button.svelte';
	import { LEGAL_CONFIG } from '@repo/product-config/src/config/legal.ts';
	import { analyticsPreferencesContext } from '#lib/analytics/preferences.svelte.ts';

	let { docsPublished }: { docsPublished: boolean } = $props();

	const preferences = analyticsPreferencesContext.get();
	const privacyPath = preferences.config.enabled ? '/privacy?preferences' : '/privacy';
</script>

<footer class="mt-auto pt-24">
	<div class="mx-auto max-w-6xl px-6 lg:px-12">
		<div
			class="-mx-2 w-[calc(100%+1rem)] rounded-t-2xl border-t marketing-shell-panel-footer marketing-footer-mask px-8 pt-8 pb-32 lg:-mx-8 lg:w-[calc(100%+4rem)] lg:px-8"
		>
			<div class="flex items-start justify-between sm:items-center">
				<p class="text-xs text-muted-foreground">
					<T
						keyName="footer.copyright"
						params={{
							year: new Date().getFullYear().toString(),
							brand: LEGAL_CONFIG.brandName
						}}
					/>
				</p>
				<nav
					class="flex flex-col items-end gap-0 text-xs text-muted-foreground sm:flex-row sm:items-center sm:gap-2"
				>
					{#if docsPublished}
						<Button variant="ghost-muted" size="footer" href={resolve(localizedHref('/docs'))}>
							<T keyName="footer.docs" />
						</Button>
					{/if}
					<Button variant="ghost-muted" size="footer" href={resolve(localizedHref('/about'))}>
						<T keyName="footer.about" />
					</Button>
					<Button variant="ghost-muted" size="footer" href={resolve(localizedHref('/contact'))}>
						<T keyName="footer.contact" />
					</Button>
					<Button variant="ghost-muted" size="footer" href={resolve(localizedHref('/impressum'))}>
						<T keyName="footer.impressum" />
					</Button>
					<Button variant="ghost-muted" size="footer" href={resolve(localizedHref('/terms'))}>
						<T keyName="footer.terms" />
					</Button>
					<Button variant="ghost-muted" size="footer" href={resolve(localizedHref(privacyPath))}>
						<T keyName="footer.privacy" />
					</Button>
				</nav>
			</div>
		</div>
	</div>
</footer>
