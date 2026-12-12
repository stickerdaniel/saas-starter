<script lang="ts">
	import { Html, Body, Preview, Container } from '@better-svelte-email/components';
	import { Alert, Badge, Button, Card } from '#lib/emails/components/ui/index.js';
	import { EmailHead, EmailHeader, EmailFooter } from '#lib/emails/components/layout/index.js';

	let {
		lang = 'en',
		invitationUrl = 'https://example.com/en/accept-invitation/xxx',
		badgeText = 'Organization',
		titleText = 'Join Acme',
		descriptionText = 'Ada invited you to join Acme.',
		previewText = 'Ada invited you to Acme',
		introText = 'Accept the invitation to work with your team in Acme. Sign in or create an account with this email address first.',
		buttonText = 'Accept invitation',
		expiryText = 'This invitation expires in 48 hours.',
		disclaimerText = 'If you did not expect this invitation, you can ignore this email.'
	}: {
		lang?: string;
		invitationUrl?: string;
		badgeText?: string;
		titleText?: string;
		descriptionText?: string;
		previewText?: string;
		introText?: string;
		buttonText?: string;
		expiryText?: string;
		disclaimerText?: string;
	} = $props();
</script>

<Html {lang}>
	<EmailHead />
	<Body class="mx-auto my-auto bg-white px-2 font-sans dark:bg-zinc-950">
		<Preview preview={previewText} />
		<Container class="mx-auto my-10 max-w-md p-5">
			<Card.Root>
				<EmailHeader />
				<Card.Header>
					<Badge variant="secondary" class="mb-2">{badgeText}</Badge>
					<Card.Title>{titleText}</Card.Title>
					<Card.Description>{descriptionText}</Card.Description>
				</Card.Header>

				<Card.Content>
					<p class="mb-4 text-sm text-foreground dark:text-zinc-50">
						{introText}
					</p>

					<Button class="mb-4" href={invitationUrl}>{buttonText}</Button>

					<Alert.Root class="mb-4">
						<Alert.Description>
							{expiryText}
						</Alert.Description>
					</Alert.Root>

					<p class="text-sm text-muted-foreground dark:text-zinc-400">
						{disclaimerText}
					</p>
				</Card.Content>

				<Card.Footer>
					<EmailFooter />
				</Card.Footer>
			</Card.Root>
		</Container>
	</Body>
</Html>
