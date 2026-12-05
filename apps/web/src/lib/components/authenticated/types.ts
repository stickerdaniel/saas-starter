import type { LucideIcon } from '@lucide/svelte';
import type { ComponentProps, Snippet } from 'svelte';
import type { Root as SidebarRoot } from '@repo/ui/src/components/ui/sidebar/index.ts';
import type { PasskeyOfferState } from '#lib/components/auth/passkey-enrollment.svelte.ts';

export interface NavSubItem {
	id: string;
	label: string;
	url: string;
	isActive?: boolean;
	/** Timestamp for relative time display (e.g. "3d ago") */
	timestamp?: number;
}

export interface NavItem {
	translationKey: string;
	/** Navigates to this path (renders an anchor). Omit when using `onSelect`. */
	url?: string;
	/**
	 * Runs an action instead of navigating (renders a `<button type="button">`).
	 * Used when the item has no `url`, e.g. opening a dialog or command palette.
	 */
	onSelect?: () => void;
	icon?: LucideIcon;
	isActive?: boolean;
	badge?: number;
	/** When true, item has a collapsible toggle with sub-items */
	collapsible?: boolean;
	/** Sub-items shown under collapsible toggle */
	subItems?: NavSubItem[];
	/** Keyboard shortcut keys (e.g. ["⌘", "⇧", "1"]) */
	kbd?: string[];
	/** When true, clicking the main button does nothing (e.g. already on empty thread) */
	disableNav?: boolean;
	/** Stable selector for E2E tests (e.g. "sidebar-nav-ai-chat") */
	testId?: string;
}

export interface HeaderDropdownItem {
	translationKey: string;
	url: string;
	icon: LucideIcon;
}

export type HeaderConfig = {
	icon: LucideIcon;
	href: string;
	dropdownItems?: HeaderDropdownItem[];
} & ({ title: string; titleKey?: never } | { titleKey: string; title?: never });

export interface FooterLink {
	translationKey: string;
	url: string;
	icon: LucideIcon;
	condition?: boolean;
	/** Keyboard shortcut keys (e.g. ["⌘", "."]) */
	kbd?: string[];
	tourAnchor?: string;
}

export interface SidebarConfig {
	header: HeaderConfig;
	navItems: NavItem[];
	footerLinks?: FooterLink[];
}

export interface User {
	name: string;
	email: string;
	image?: string;
	role?: string;
}

export type ShellTourBridge = { sidebarElement: HTMLElement | null; passkey: PasskeyOfferState };

export type ShellTour = {
	holdsMobileSheet(): boolean;
	sheetContentProps: ComponentProps<typeof SidebarRoot>['mobileSheetContentProps'];
	requestStart(): () => void;
	bridge: Snippet<[ShellTourBridge]>;
};
