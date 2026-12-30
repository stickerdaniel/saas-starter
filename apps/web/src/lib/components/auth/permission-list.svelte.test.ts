import { afterEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount, type ComponentProps } from 'svelte';
import type * as Svelte from 'svelte';
import { computeAccessibleName } from 'dom-accessibility-api';
import GlobeIcon from '@lucide/svelte/icons/globe';
import LinkIcon from '@lucide/svelte/icons/link';

vi.mock('svelte', () =>
	vi.importActual<typeof Svelte>('../../../../node_modules/svelte/src/index-client.js')
);
vi.mock('esm-env', () => ({ BROWSER: true, DEV: true }));

import PermissionList from './permission-list.svelte';

type Props = ComponentProps<typeof PermissionList>;

let component: ReturnType<typeof mount> | undefined;

function render(props: Props) {
	component = mount(PermissionList, { target: document.body, props });
	flushSync();
}

const checkboxes = () => Array.from(document.querySelectorAll<HTMLElement>('[role=checkbox]'));

const announced = () =>
	checkboxes().map((box) => ({
		name: computeAccessibleName(box),
		checked: box.getAttribute('aria-checked'),
		disabled: box.matches(':disabled')
	}));

function checkbox(name: string) {
	const box = checkboxes().find((candidate) => computeAccessibleName(candidate) === name);
	if (!box) throw new Error(`No checkbox named ${name}`);
	return box;
}

const items = () => Array.from(document.querySelectorAll('li'));

function spoken(item: Element) {
	const copy = item.cloneNode(true) as Element;
	for (const hidden of copy.querySelectorAll('[aria-hidden=true]')) hidden.remove();
	return copy.textContent?.replace(/\s+/g, ' ').trim();
}

const mark = (item: Element | undefined) => item?.querySelector('svg')?.innerHTML;

afterEach(async () => {
	if (component) await unmount(component);
	component = undefined;
	document.body.replaceChildren();
});

describe('PermissionList', () => {
	it('reports the toggled row and shows the state the page answers with', () => {
		const onchange = vi.fn((_id: string, checked: boolean) => {
			props.rows = props.rows.map((row) => ({ ...row, checked }));
		});
		const props = $state({
			label: 'Permissions',
			rows: [
				{ id: 'post', text: 'Post messages', checked: true },
				{ id: 'delete', text: 'Delete messages', checked: true }
			],
			onchange
		});
		render(props);

		checkbox('Post messages').click();
		flushSync();
		expect(onchange).toHaveBeenLastCalledWith('post', false);
		expect(announced().map(({ checked }) => checked)).toEqual(['false', 'false']);

		const text = Array.from(document.querySelectorAll('label')).find(
			(label) => label.textContent === 'Delete messages'
		);
		text?.click();
		flushSync();
		expect(onchange).toHaveBeenLastCalledWith('delete', true);
		expect(announced().map(({ checked }) => checked)).toEqual(['true', 'true']);
	});

	it('keeps a locked row fixed under its own name beside a row a person can change', () => {
		const onchange = vi.fn();
		render({
			label: 'Permissions',
			rows: [
				{ id: 'read', text: 'Read', checked: true, lockedLabel: 'Read (always included)' },
				{ id: 'post', text: 'Post', checked: false, lockedLabel: 'Post (not requested)' },
				{ id: 'delete', text: 'Delete', checked: true }
			],
			onchange
		});

		expect(announced()).toEqual([
			{ name: 'Read (always included)', checked: 'true', disabled: true },
			{ name: 'Post (not requested)', checked: 'false', disabled: true },
			{ name: 'Delete', checked: 'true', disabled: false }
		]);
		for (const box of checkboxes().slice(0, 2)) box.click();
		expect(onchange).not.toHaveBeenCalled();
	});

	it('lets nobody change a row while the list is disabled', () => {
		const onchange = vi.fn();
		render({
			label: 'Permissions',
			rows: [{ id: 'post', text: 'Post', checked: true }],
			disabled: true,
			onchange
		});

		checkbox('Post').click();
		expect(onchange).not.toHaveBeenCalled();
		expect(announced()).toEqual([{ name: 'Post', checked: 'true', disabled: true }]);
	});

	it('offers no control without onchange and tells a missing permission apart', () => {
		render({
			label: 'Permissions',
			rows: [
				{ id: 'read', text: 'Read', level: 'View', checked: true },
				{ id: 'profile', text: 'Profile', checked: true },
				{ id: 'post', text: 'Post', checked: false, lockedLabel: 'Post (not requested)' }
			]
		});

		expect(document.querySelector('button, input, label, [role=checkbox]')).toBeNull();
		expect(items().map(spoken)).toEqual(['Read View', 'Profile', 'Post (not requested)']);
		const [read, profile, post] = items().map(mark);
		expect(read).toBeTruthy();
		expect(profile).toBe(read);
		expect(post).toBeTruthy();
		expect(post).not.toBe(read);
	});

	it('ends the named list with the notes, each read as its text alone', () => {
		render({
			label: 'Permissions',
			rows: [{ id: 'read', text: 'Read', checked: true }],
			notes: [
				{ icon: LinkIcon, text: 'Your account is linked' },
				{ icon: GlobeIcon, text: 'app.example.test gets this access' }
			]
		});

		const list = document.querySelector('ul')!;
		expect(computeAccessibleName(list)).toBe('Permissions');
		expect(Array.from(list.children, spoken)).toEqual([
			'Read',
			'Your account is linked',
			'app.example.test gets this access'
		]);
		for (const note of items().slice(1)) {
			expect(note.querySelector('svg')?.getAttribute('aria-hidden')).toBe('true');
		}
	});
});
