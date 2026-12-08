export type Placement = 'right' | 'below' | 'above';

type Box = {
	left: number;
	top: number;
	right: number;
	bottom: number;
	width: number;
	height: number;
};

export type PlacementInput = {
	anchor: Box;
	rail: Box | null;
	sheetWidth: number | null;
	viewport: { width: number; height: number };
};

export const PAD = 16;
const GAP = 12;
const MAX_WIDTH = 300;
const SHEET_INSET = 24;
const ARROW_EDGE = 16;

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(value, max));

export function cardWidth({ sheetWidth, viewport }: PlacementInput): number {
	const limits = [MAX_WIDTH, viewport.width - 2 * PAD];
	if (sheetWidth !== null) limits.push(sheetWidth - SHEET_INSET);
	return Math.min(...limits);
}

export function placeCard(input: PlacementInput, width: number, height: number) {
	const { anchor, rail, sheetWidth, viewport } = input;
	const maxTop = viewport.height - PAD - height;
	const maxLeft = viewport.width - PAD - width;
	if (sheetWidth === null) {
		const centre = anchor.top + anchor.height / 2;
		const top = clamp(centre - 2 * ARROW_EDGE, PAD, maxTop);
		return {
			placement: 'right' as Placement,
			left: clamp((rail?.right ?? anchor.right) + GAP, PAD, maxLeft),
			top,
			arrow: clamp(centre - top, ARROW_EDGE, height - ARROW_EDGE)
		};
	}
	const below = anchor.bottom + GAP;
	const placement: Placement = below + height > viewport.height - PAD ? 'above' : 'below';
	const left = clamp(anchor.left, PAD, maxLeft);
	return {
		placement,
		left,
		top: clamp(placement === 'below' ? below : anchor.top - GAP - height, PAD, maxTop),
		arrow: clamp(anchor.left + 2 * ARROW_EDGE - left, ARROW_EDGE, width - ARROW_EDGE)
	};
}
