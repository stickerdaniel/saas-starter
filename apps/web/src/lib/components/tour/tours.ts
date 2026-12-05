import type { FunctionArgs } from 'convex/server';
import type { api } from '@repo/backend/convex/_generated/api.js';

type FinishArgs = FunctionArgs<typeof api.tours.finish>;
export type TourId = FinishArgs['tourId'];
export type TourOutcome = FinishArgs['outcome'];

export type TourStep = {
	anchor: string;
	title: string;
	body: string;
	audience?: 'admin';
};

export type Tour = {
	id: TourId;
	steps: readonly TourStep[];
};

export const APP_SHELL_TOUR = {
	id: 'app-shell',
	steps: [
		{
			anchor: '[data-testid="sidebar-nav-community-chat"]',
			title: 'app.tour.steps.community_chat.title',
			body: 'app.tour.steps.community_chat.body'
		},
		{
			anchor: '[data-testid="sidebar-nav-ai-chat"]',
			title: 'app.tour.steps.ai_chat.title',
			body: 'app.tour.steps.ai_chat.body'
		},
		{
			anchor: '[data-tour="admin-panel"]',
			title: 'app.tour.steps.admin_panel.title',
			body: 'app.tour.steps.admin_panel.body',
			audience: 'admin'
		},
		{
			anchor: '#user-menu-trigger',
			title: 'app.tour.steps.user_menu.title',
			body: 'app.tour.steps.user_menu.body'
		}
	]
} as const satisfies Tour;

export function stepsFor(tour: Tour, role: string | undefined): TourStep[] {
	return tour.steps.filter((step) => step.audience === undefined || step.audience === role);
}
