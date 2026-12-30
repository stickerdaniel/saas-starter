<script lang="ts">
	import type { Component } from 'svelte';
	import CheckIcon from '@lucide/svelte/icons/check';
	import XIcon from '@lucide/svelte/icons/x';
	import { Checkbox } from '@repo/ui/src/components/ui/checkbox/index.ts';

	type PermissionRow = {
		id: string;
		text: string;
		level?: string;
		checked: boolean;
		lockedLabel?: string;
	};
	type ReadOnlyRow = PermissionRow & ({ checked: true } | { lockedLabel: string });
	type NoteRow = { icon: Component; text: string };
	type Props = {
		label: string;
		notes?: readonly NoteRow[];
		disabled?: boolean;
	} & (
		| { rows: readonly PermissionRow[]; onchange: (id: string, checked: boolean) => void }
		| { rows: readonly ReadOnlyRow[]; onchange?: never }
	);

	let { label, rows, notes = [], disabled = false, onchange }: Props = $props();
	const id = $props.id();
</script>

<div class="flex flex-col gap-4">
	<p id="{id}-label" class="font-medium">{label}</p>
	<ul aria-labelledby="{id}-label" class="divide-y overflow-hidden rounded-md border">
		{#each rows as row (row.id)}
			{@const textClass = ['flex-1 wrap-anywhere', !row.checked && 'text-muted-foreground']}
			<li class="flex items-start gap-3 p-3 text-sm leading-snug">
				{#if onchange}
					<Checkbox
						id="{id}-{row.id}"
						bind:checked={() => row.checked, (checked) => onchange(row.id, checked)}
						disabled={disabled || row.lockedLabel !== undefined}
						aria-label={row.lockedLabel}
						class="mt-px"
					/>
					<label for="{id}-{row.id}" class={textClass}>{row.text}</label>
				{:else}
					{@const Mark = row.checked ? CheckIcon : XIcon}
					<Mark
						aria-hidden="true"
						class={['mt-px size-4 shrink-0', !row.checked && 'text-muted-foreground']}
					/>
					{#if row.lockedLabel !== undefined}
						<span class="sr-only">{row.lockedLabel}</span>
					{/if}
					<span aria-hidden={row.lockedLabel !== undefined || undefined} class={textClass}>
						{row.text}
					</span>
				{/if}
				{#if row.level}
					<span class="shrink-0 text-xs font-medium text-muted-foreground">{row.level}</span>
				{/if}
			</li>
		{/each}
		{#each notes as { icon: Icon, text } (text)}
			<li class="flex items-start gap-3 bg-muted/50 p-3 text-sm leading-snug">
				<Icon aria-hidden="true" class="mt-px size-4 shrink-0" />
				<span class="flex-1 wrap-anywhere">{text}</span>
			</li>
		{/each}
	</ul>
</div>
