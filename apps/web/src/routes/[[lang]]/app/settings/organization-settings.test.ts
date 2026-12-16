import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mount, tick, unmount } from 'svelte';
import type * as Svelte from 'svelte';
import { getFunctionName, type FunctionReference } from 'convex/server';
import { ConvexError } from 'convex/values';
import type { OrganizationDetail } from './organization-rules';

vi.mock('svelte', () =>
	vi.importActual<typeof Svelte>('../../../../../node_modules/svelte/src/index-client.js')
);
vi.mock('esm-env', () => ({ BROWSER: true, DEV: true }));

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const NOW = Date.UTC(2026, 11, 11, 12);

type Handler = (args: Record<string, unknown>) => Promise<unknown>;
const convex = vi.hoisted(() => ({
	handlers: {} as Record<string, Handler>,
	calls: [] as Array<[string, Record<string, unknown>]>
}));
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));

vi.mock('convex-svelte', async () => {
	const { organizationQuery } = await import('./test-fixtures/organization-query.svelte.ts');
	return {
		useConvexClient: () => ({
			mutation: (reference: FunctionReference<'mutation'>, args: Record<string, unknown>) => {
				const name = getFunctionName(reference).split(':')[1] ?? '';
				convex.calls.push([name, args]);
				const handler = convex.handlers[name];
				return handler ? handler(args) : Promise.resolve(null);
			}
		}),
		useQuery: () => ({
			get data() {
				return organizationQuery.data;
			},
			error: undefined,
			isStale: false,
			isLoading: false
		})
	};
});
vi.mock('svelte-sonner', () => ({ toast }));

import OrganizationSettingsHarness from './test-fixtures/OrganizationSettingsHarness.svelte';
import { organizationQuery } from './test-fixtures/organization-query.svelte.ts';

type Member = OrganizationDetail['members'][number];
type Invitation = OrganizationDetail['invitations'][number];

const person = (id: string, name: string, role: string, extra: Partial<Member> = {}): Member => ({
	id,
	userId: `user-${id}`,
	name,
	image: null,
	email: `${id}@northwind.test`,
	role,
	closed: false,
	createdAt: 0,
	...extra
});

const ada = (role: string) => person('ada', 'Ada Lovelace', role);
const grace = person('grace', 'Grace Hopper', 'admin');
const linus = person('linus', 'Linus Park', 'member');
const mira = person('mira', 'Mira Chen', 'member', { closed: true });

const invitation = (
	id: string,
	email: string,
	role: string | null,
	expiresAt: number,
	inviterId = 'user-ada'
): Invitation => ({ id, email, role, expiresAt, inviterId });

function organization(
	role: string,
	members: Member[],
	invitations: Invitation[] = []
): OrganizationDetail {
	return {
		organization: {
			id: 'org',
			name: 'Northwind Studio',
			slug: 'northwind',
			logo: null,
			createdAt: 0
		},
		memberId: 'ada',
		role,
		members,
		invitations
	};
}

let component: ReturnType<typeof mount> | undefined;

async function render(detail: OrganizationDetail) {
	organizationQuery.data = detail;
	component = mount(OrganizationSettingsHarness, { target: document.body });
	await tick();
	await vi.waitFor(() => expect(document.body.textContent).toContain('Members'));
}

const text = () => document.body.textContent ?? '';
const buttons = (root: ParentNode = document) => Array.from(root.querySelectorAll('button'));
const button = (label: string, root: ParentNode = document) =>
	buttons(root).find(
		(candidate) =>
			candidate.getAttribute('aria-label') === label || candidate.textContent?.trim() === label
	);
const labels = (root: ParentNode) =>
	buttons(root).map((candidate) => candidate.textContent?.trim());

function row(content: string) {
	const found = Array.from(document.querySelectorAll('li')).find((item) =>
		item.textContent?.includes(content)
	);
	if (!found) throw new Error(`No row with ${content}`);
	return found;
}

function roleText(name: string) {
	const found = row(name);
	expect(buttons(found)).toEqual([]);
	return found.lastElementChild?.textContent?.trim();
}

const refused = (code: string) => () => Promise.reject(new ConvexError({ code }));
const flush = async () => {
	for (let step = 0; step < 5; step++) await tick();
};

beforeEach(() => {
	vi.useFakeTimers({ toFake: ['Date'], now: NOW });
	convex.handlers = {};
	convex.calls = [];
});

afterEach(async () => {
	if (component) await unmount(component);
	component = undefined;
	organizationQuery.data = undefined;
	document.body.replaceChildren();
	vi.useRealTimers();
	vi.clearAllMocks();
});

describe('organization settings views', () => {
	it('shows an owner the name field, Invite member and every manager control', async () => {
		await render(organization('owner', [ada('owner'), grace, linus, mira]));

		expect(document.querySelector<HTMLInputElement>('input')?.value).toBe('Northwind Studio');
		expect(button('Invite member')).toBeDefined();
		expect(document.querySelector('input[inputmode="email"]')).toBeNull();
		expect(text()).toContain('4 people in Northwind Studio.');
		expect(roleText('Ada Lovelace')).toBe('Owner');
		expect(button('Admin, role of Grace Hopper')).toBeDefined();
		expect(button('Member, role of Linus Park')).toBeDefined();
		expect(button('Remove Mira Chen')).toBeDefined();
		expect(text()).toContain('Delete organization');
		expect(text()).toContain(
			'Removes Northwind Studio for all 4 members and cancels 0 pending invitations.'
		);
	});

	it('blocks Leave for the sole open owner and says why', async () => {
		await render(organization('owner', [ada('owner'), linus]));

		expect(text()).toContain(
			'You are the only owner. Make another member an owner before you leave.'
		);
		expect(button('Leave')?.disabled).toBe(true);
	});

	it('shows an admin role controls for members and admins only, and no Delete', async () => {
		const owner = person('olga', 'Olga Owner', 'owner');
		await render(organization('admin', [owner, ada('admin'), linus]));

		expect(button('Invite member')).toBeDefined();
		expect(roleText('Olga Owner')).toBe('Owner');
		expect(button('Member, role of Linus Park')).toBeDefined();
		expect(roleText('Ada Lovelace')).toBe('Admin');
		expect(text()).not.toContain('Delete organization');
		expect(button('Leave')?.disabled).toBe(false);
	});

	it('shows a member the name as text, roles as text and only Leave', async () => {
		const hidden = (member: Member) => ({ ...member, email: null });
		await render(
			organization('member', [hidden(person('olga', 'Olga Owner', 'owner')), hidden(ada('member'))])
		);

		expect(document.querySelector('input')).toBeNull();
		expect(text()).toContain('Northwind Studio');
		expect(button('Invite member')).toBeUndefined();
		expect(buttons().filter((candidate) => candidate.getAttribute('aria-label'))).toEqual([]);
		expect(roleText('Olga Owner')).toBe('Owner');
		expect(roleText('Ada Lovelace')).toBe('Member');
		expect(button('Leave')?.disabled).toBe(false);
		expect(text()).not.toContain('Delete organization');
	});

	it('shows a single-member organization without Leave or Delete', async () => {
		await render(organization('owner', [ada('owner')]));

		expect(text()).toContain('It starts as your own name.');
		expect(text()).toContain('Only you so far.');
		expect(button('Leave')).toBeUndefined();
		expect(text()).not.toContain('Delete organization');
	});

	it('shows an admin a closed owner row without Remove', async () => {
		const closedOwner = person('olga', 'Olga Owner', 'owner', { closed: true });
		await render(organization('admin', [closedOwner, ada('admin')]));

		expect(row('Olga Owner').textContent).toContain('Closed account');
		expect(row('Olga Owner').textContent).not.toContain('olga@northwind.test');
		expect(button('Remove Olga Owner')).toBeUndefined();
	});

	it('shows a closed member row with Remove in place of the role control', async () => {
		await render(organization('owner', [ada('owner'), mira]));

		expect(row('Mira Chen').textContent).toContain('Closed account');
		expect(button('Remove Mira Chen')).toBeDefined();
		expect(button('Member, role of Mira Chen')).toBeUndefined();
	});
});

describe('pending invitations', () => {
	it('shows an admin a live owner invitation with Revoke and no Resend', async () => {
		await render(
			organization(
				'admin',
				[ada('admin')],
				[invitation('i1', 'boss@x.test', 'owner', NOW + 19 * HOUR)]
			)
		);

		expect(row('boss@x.test').textContent).toContain('Expires in 19 hours');
		expect(labels(row('boss@x.test'))).toEqual(['Revoke']);
	});

	it('shows an expired invitation with Invite again', async () => {
		await render(
			organization('owner', [ada('owner')], [invitation('i1', 'late@x.test', 'member', NOW - 1)])
		);

		expect(row('late@x.test').textContent).toContain('Expired');
		expect(labels(row('late@x.test'))).toEqual(['Revoke', 'Invite again']);
	});

	it('omits the inviter clause when the inviter is no member', async () => {
		await render(
			organization(
				'owner',
				[ada('owner')],
				[invitation('i1', 'sam@x.test', 'member', NOW + 44 * HOUR, 'user-gone')]
			)
		);

		expect(row('sam@x.test').textContent).toContain('Invited as member');
		expect(row('sam@x.test').textContent).not.toContain(' by ');
	});

	it.each([
		['the same role', 'owner', 'member'],
		['a different role', 'owner', 'admin'],
		['a live owner invitation seen by an admin', 'admin', 'owner']
	])('offers only Revoke on an expired row next to a live row with %s', async (_, viewer, live) => {
		await render(
			organization(
				viewer,
				[ada(viewer)],
				[
					invitation('old', 'Pat@x.test', 'member', NOW - HOUR),
					invitation('new', 'pat@x.test', live, NOW + HOUR)
				]
			)
		);

		const expired = row('Pat@x.test');
		expect(expired.textContent).toContain('Expired');
		expect(labels(expired)).toEqual(['Revoke']);
	});
});

describe('sending invitations', () => {
	const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]');

	async function openInvite() {
		button('Invite member')!.click();
		await vi.waitFor(() => expect(dialog()).not.toBeNull());
	}

	async function invite(addresses: string) {
		await openInvite();
		const input = dialog()!.querySelector<HTMLInputElement>('input')!;
		input.value = addresses;
		input.dispatchEvent(new Event('input', { bubbles: true }));
		await tick();
		button('Send invitation', dialog()!)!.click();
		return input;
	}

	it('opens a dialog named after the organization with the role hint', async () => {
		await render(organization('owner', [ada('owner')]));
		await openInvite();

		expect(dialog()!.textContent).toContain('Invite to Northwind Studio');
		expect(dialog()!.textContent).toContain('We email them a link that works for 48 hours.');
		expect(dialog()!.textContent).toContain("Uses the organization's workspace.");
		expect(button('Send invitation', dialog()!)?.disabled).toBe(true);
	});

	it('closes the dialog and lists the new invitation in its own card', async () => {
		convex.handlers.invite = (args) => {
			organizationQuery.data = organization(
				'owner',
				[ada('owner')],
				[invitation('new', String(args.email), 'member', NOW + 48 * HOUR)]
			);
			return Promise.resolve({ invitationId: 'new' });
		};
		await render(organization('owner', [ada('owner')]));
		expect(text()).not.toContain('Pending invitations');

		await invite('alex@x.test');

		await vi.waitFor(() => expect(dialog()).toBeNull());
		expect(toast.success).toHaveBeenCalledWith('Invitation sent to alex@x.test.');
		expect(text()).toContain('Pending invitations');
		expect(text()).toContain('Each invitation link works for 48 hours.');
		expect(row('alex@x.test').textContent).toContain('Invited as member by Ada Lovelace');
	});

	it('keeps the dialog open with the refused address and its error', async () => {
		convex.handlers.invite = refused('USER_IS_ALREADY_INVITED_TO_THIS_ORGANIZATION');
		await render(organization('owner', [ada('owner')]));

		const input = await invite('taken@x.test');

		await vi.waitFor(() => expect(toast.error).toHaveBeenCalledOnce());
		expect(toast.error).toHaveBeenCalledWith(
			'Could not invite taken@x.test. This address already has an open invitation.'
		);
		await flush();
		expect(dialog()).not.toBeNull();
		expect(input.value).toBe('taken@x.test');
		expect(toast.success).not.toHaveBeenCalled();
	});

	it('sends each address once in order and keeps only the refused one', async () => {
		convex.handlers.invite = (args) =>
			args.email === 'b@x.test'
				? refused('USER_IS_ALREADY_INVITED_TO_THIS_ORGANIZATION')()
				: Promise.resolve({ invitationId: 'new' });
		await render(organization('owner', [ada('owner')]));

		const input = await invite('a@x.test, B@x.test, b@x.test');
		await vi.waitFor(() => expect(input.value).toBe('b@x.test'));

		expect(convex.calls).toEqual([
			['invite', { organizationId: 'org', email: 'a@x.test', role: 'member' }],
			['invite', { organizationId: 'org', email: 'b@x.test', role: 'member' }]
		]);
		expect(toast.error).toHaveBeenCalledOnce();
		expect(toast.success).toHaveBeenCalledWith('Invitation sent to a@x.test.');
		expect(dialog()).not.toBeNull();
	});

	it('removes the pending card once the last invitation is revoked', async () => {
		convex.handlers.cancelInvitation = () => {
			organizationQuery.data = organization('owner', [ada('owner')]);
			return Promise.resolve(null);
		};
		await render(
			organization('owner', [ada('owner')], [invitation('i1', 'sam@x.test', 'member', NOW + HOUR)])
		);
		expect(text()).toContain('Pending invitations');

		button('Revoke the invitation for sam@x.test')!.click();

		await vi.waitFor(() => expect(text()).not.toContain('Pending invitations'));
		expect(toast.success).toHaveBeenCalledWith('Invitation for sam@x.test revoked.');
	});
});

describe('Invite again', () => {
	const expired = invitation('old', 'late@x.test', 'member', NOW - HOUR);

	async function inviteAgain() {
		await render(organization('owner', [ada('owner')], [expired]));
		button('Invite again: late@x.test')!.click();
		await flush();
	}

	it('cancels the captured row after the server created a new one', async () => {
		convex.handlers.invite = () => Promise.resolve({ invitationId: 'fresh' });
		await inviteAgain();

		await vi.waitFor(() => expect(convex.calls).toHaveLength(2));
		expect(convex.calls).toEqual([
			['invite', { organizationId: 'org', email: 'late@x.test', role: 'member', resend: true }],
			['cancelInvitation', { invitationId: 'old' }]
		]);
	});

	it('cancels nothing when the server renewed the same row', async () => {
		convex.handlers.invite = () => Promise.resolve({ invitationId: 'old' });
		await inviteAgain();

		await vi.waitFor(() => expect(toast.success).toHaveBeenCalled());
		expect(convex.calls.map(([name]) => name)).toEqual(['invite']);
	});

	it('cancels nothing when the invite is refused', async () => {
		convex.handlers.invite = () =>
			Promise.reject(new ConvexError({ code: 'RATE_LIMITED', retryAfter: 90_000 }));
		await inviteAgain();

		await vi.waitFor(() => expect(toast.error).toHaveBeenCalled());
		expect(toast.error).toHaveBeenCalledWith(
			'Could not invite late@x.test. Too many invitations. Try again in 2 minutes.'
		);
		expect(convex.calls.map(([name]) => name)).toEqual(['invite']);
	});

	it('keeps the new invitation and the expired row when cleanup fails', async () => {
		convex.handlers.invite = () => Promise.resolve({ invitationId: 'fresh' });
		convex.handlers.cancelInvitation = refused('YOU_ARE_NOT_ALLOWED_TO_CANCEL_THIS_INVITATION');
		await inviteAgain();

		await vi.waitFor(() => expect(toast.error).toHaveBeenCalledOnce());
		expect(toast.error).toHaveBeenCalledWith(
			'A new invitation went to late@x.test. The expired one is still listed. Revoke it to remove it.'
		);
		expect(convex.calls.map(([name]) => name)).toEqual(['invite', 'cancelInvitation']);
		expect(labels(row('late@x.test'))).toContain('Revoke');
	});
});
