import * as Schema from 'effect/Schema';

export const TOUR_IDS = ['app-shell'] as const;

export const TourId = Schema.Literals(TOUR_IDS);
export type TourId = typeof TourId.Type;

export const TourOutcome = Schema.Literals(['completed', 'dismissed']);
export type TourOutcome = typeof TourOutcome.Type;

export const TourStepId = Schema.Literals([
	'community-chat',
	'ai-chat',
	'admin-panel',
	'user-menu'
]);

export const TourStatus = Schema.NullOr(
	Schema.Union([TourOutcome, Schema.Struct({ step: Schema.String })])
);
