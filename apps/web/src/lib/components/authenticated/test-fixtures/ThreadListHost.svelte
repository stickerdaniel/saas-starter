<script lang="ts">
	import { ConfirmDialog } from '@repo/ui/src/components/ui/confirm-dialog/index.ts';
	import * as Sidebar from '@repo/ui/src/components/ui/sidebar/index.ts';
	import { untrack } from 'svelte';
	import SidebarThreadList from '../sidebar-thread-list.svelte';
	import type { NavSubItem } from '../types';

	interface Props {
		threads: NavSubItem[];
		hasMore?: boolean;
		onShowMore?: () => void;
		rename?: (threadId: string, title: string) => Promise<unknown>;
		remove?: (threadId: string) => Promise<unknown>;
	}

	let {
		threads,
		hasMore = false,
		onShowMore = () => {},
		rename = async () => {},
		remove = async () => {}
	}: Props = $props();

	let items = $state.raw(untrack(() => threads));

	async function onRename(threadId: string, title: string) {
		await rename(threadId, title);
		items = items.map((item) => (item.id === threadId ? { ...item, label: title } : item));
	}

	async function onDelete(threadId: string) {
		await remove(threadId);
		items = items.filter((item) => item.id !== threadId);
	}
</script>

<Sidebar.Provider afterNavigate={() => {}}>
	<Sidebar.Group>
		<SidebarThreadList {items} {hasMore} {onShowMore} {onRename} {onDelete} />
	</Sidebar.Group>
	<main id="main-content"><textarea></textarea></main>
</Sidebar.Provider>
<ConfirmDialog />
