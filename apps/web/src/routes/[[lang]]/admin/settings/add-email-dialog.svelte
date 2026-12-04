<script lang="ts">
	import * as Dialog from '@repo/ui/src/components/ui/dialog/index.ts';
	import * as Field from '@repo/ui/src/components/ui/field/index.ts';
	import { Button } from '@repo/ui/src/components/ui/button/index.ts';
	import { Input } from '@repo/ui/src/components/ui/input/index.ts';
	import PlusIcon from '@lucide/svelte/icons/plus';
	import { T, getTranslate } from '@tolgee/svelte';
	import { haptic } from '@repo/ui/src/hooks/use-haptic.svelte.ts';
	import { toast } from 'svelte-sonner';
	import { addEmailForm } from './data.remote';
	import { addEmailSchema } from './email-schema';
	import { translateRemoteFormIssues } from '#lib/utils/validation-i18n.js';

	const { t } = getTranslate();

	interface Props {
		open?: boolean;
	}

	let { open = $bindable(false) }: Props = $props();

	const hasEmailError = $derived((addEmailForm.fields.email.issues()?.length ?? 0) > 0);

	function handleOpenChange(isOpen: boolean) {
		open = isOpen;
	}
</script>

<Dialog.Root {open} onOpenChange={handleOpenChange}>
	<Dialog.Trigger>
		{#snippet child({ props })}
			<Button {...props} variant="outline" size="sm" data-testid="add-email-button">
				<PlusIcon class="mr-2 h-4 w-4" />
				<T keyName="admin.settings.add_email" />
			</Button>
		{/snippet}
	</Dialog.Trigger>
	<Dialog.Content class="sm:max-w-106.25">
		<Dialog.Header>
			<Dialog.Title><T keyName="admin.settings.add_email_dialog_title" /></Dialog.Title>
			<Dialog.Description>
				<T keyName="admin.settings.add_email_dialog_desc" />
			</Dialog.Description>
		</Dialog.Header>
		<form
			{...addEmailForm.preflight(addEmailSchema).enhance(async (form) => {
				try {
					await form.submit();
					// Check if server returned validation errors (e.g., duplicate email)
					const issues = addEmailForm.fields.email.issues() ?? [];
					if (issues.length > 0) {
						// Don't close dialog - let error be displayed
						return;
					}
					form.element.reset();
					haptic.trigger('success');
					toast.success($t('admin.settings.email_added'));
					open = false;
				} catch {
					haptic.trigger('error');
					toast.error($t('admin.settings.email_add_failed'));
				}
			})}
			class="grid gap-4"
		>
			<Field.Group>
				<Field.Field>
					<Field.Label for="email"><T keyName="admin.settings.column_email" /></Field.Label>
					<Input
						{...addEmailForm.fields.email.as('text')}
						inputmode="email"
						autocomplete="email"
						placeholder={$t('admin.settings.add_email_placeholder')}
						aria-describedby={hasEmailError ? 'email-error' : undefined}
						data-testid="add-email-input"
					/>
					<Field.Error
						id="email-error"
						errors={translateRemoteFormIssues(addEmailForm.fields.email.issues(), $t)}
						data-testid="add-email-error"
					/>
				</Field.Field>
			</Field.Group>
			<Dialog.Footer>
				<Button
					type="button"
					variant="outline"
					onclick={() => (open = false)}
					disabled={!!addEmailForm.pending}
				>
					<T keyName="common.cancel" />
				</Button>
				<Button
					type="submit"
					disabled={!!addEmailForm.pending || !addEmailForm.fields.email.value()?.trim()}
					data-testid="add-email-submit"
				>
					{#if addEmailForm.pending}
						<T keyName="common.adding" />
					{:else}
						<T keyName="admin.settings.add_email" />
					{/if}
				</Button>
			</Dialog.Footer>
		</form>
	</Dialog.Content>
</Dialog.Root>
