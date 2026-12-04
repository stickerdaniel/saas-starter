<script lang="ts">
	import { Html, Head, Body, Preview, Container } from '@better-svelte-email/components';
	// Real shadcn-svelte components (not email-safe)
	import * as Alert from '@repo/ui/src/components/ui/alert/index.ts';
	import * as Avatar from '@repo/ui/src/components/ui/avatar/index.ts';
	import { Badge } from '@repo/ui/src/components/ui/badge/index.ts';
	import { Button } from '@repo/ui/src/components/ui/button/index.ts';
	import * as Card from '@repo/ui/src/components/ui/card/index.ts';
	import * as Item from '@repo/ui/src/components/ui/item/index.ts';
	import { Progress } from '@repo/ui/src/components/ui/progress/index.ts';
	import { Separator } from '@repo/ui/src/components/ui/separator/index.ts';

	// Demo data
	const completionPercentage = 75;
	const buttonUrl = '#button-url';
	const userName = 'User';
	const userAvatar = 'https://github.com/shadcn.png';
</script>

<Html>
	<Head />
	<Body class="mx-auto my-auto bg-white px-2 font-sans">
		<Preview preview="Shadcn Reference Email (Real Components)" />
		<Container class="mx-auto my-10 max-w-md p-5">
			<Card.Root>
				<Card.Header>
					<Card.Title>CardTitle</Card.Title>
					<Card.Description>CardDescription</Card.Description>
					<Badge>Badge</Badge>
				</Card.Header>

				<Card.Content class="flex flex-col gap-4">
					<Avatar.Root loadingStatus="loaded">
						<Avatar.Image src={userAvatar} alt={userName} />
					</Avatar.Root>

					<Alert.Root>
						<Alert.Title>AlertTitle</Alert.Title>
						<Alert.Description>This is an alert description.</Alert.Description>
					</Alert.Root>

					<Progress value={completionPercentage} />

					<Item.Root>
						<Item.Header>
							<Item.Media variant="icon">&#10003;</Item.Media>
							<Item.Content>
								<Item.Title>ItemTitle</Item.Title>
								<Item.Description>ItemDescription</Item.Description>
							</Item.Content>
						</Item.Header>
					</Item.Root>

					<div class="flex flex-col gap-4">
						<Button href={buttonUrl}>Button</Button>
						<Button href={buttonUrl} variant="outline">Outline Variant Button</Button>
						<Button href={buttonUrl} variant="secondary">Secondary Variant Button</Button>
						<Button href={buttonUrl} variant="ghost">Ghost Variant Button</Button>
						<Button href={buttonUrl} variant="link">Link Variant Button</Button>
					</div>

					<Separator />
				</Card.Content>

				<Card.Footer>
					<p class="text-xs text-muted-foreground">CardFooter in text-xs text-muted-foreground</p>
				</Card.Footer>
			</Card.Root>
		</Container>
	</Body>
</Html>
