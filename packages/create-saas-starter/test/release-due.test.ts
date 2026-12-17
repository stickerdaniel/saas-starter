import { describe, expect, it } from 'vitest';
import {
	MARKER,
	PRIORITY_LABEL,
	reconcile,
	releaseDue,
	type Issue,
	type ReleaseState
} from '../scripts/release-due.js';

const now = new Date('2026-12-21T01:17:00Z');
const daysAgo = (days: number) => new Date(now.getTime() - days * 86_400_000);
const released: ReleaseState = {
	pinFormat: 4,
	mainFormat: 4,
	mainVersion: '0.4.0',
	npmVersions: ['0.3.3', '0.4.0'],
	publishedVersion: null,
	firstCommitAfterPromotionAt: null,
	now
};

describe('releaseDue', () => {
	it('is quiet in the week after a published promotion', () => {
		expect(releaseDue(released)).toEqual({ due: false });
		expect(releaseDue({ ...released, firstCommitAfterPromotionAt: daysAgo(6) })).toEqual({
			due: false
		});
	});

	it.each([
		[2, 3],
		[3, 4]
	])('flags a template format change from %i to %i with priority', (pinFormat, mainFormat) => {
		const verdict = releaseDue({ ...released, pinFormat, mainFormat });
		expect(verdict).toMatchObject({ due: true, priority: true });
		expect(verdict.due && verdict.reasons.join()).toContain(`templateSetupVersion ${mainFormat}`);
	});

	it('stays due until npm has the version on main', () => {
		expect(releaseDue({ ...released, npmVersions: ['0.3.3'] })).toMatchObject({
			due: true,
			priority: false
		});
		expect(releaseDue({ ...released, npmVersions: null })).toMatchObject({
			due: true,
			priority: false
		});
	});

	it('trusts the publication of this run before the registry serves it', () => {
		expect(releaseDue({ ...released, npmVersions: ['0.3.3'], publishedVersion: '0.4.0' })).toEqual({
			due: false
		});
		expect(
			releaseDue({ ...released, npmVersions: ['0.3.3'], publishedVersion: '0.3.3' })
		).toMatchObject({
			due: true
		});
	});

	it('flags main commits older than a week that the pin lacks', () => {
		expect(releaseDue({ ...released, firstCommitAfterPromotionAt: daysAgo(8) })).toMatchObject({
			due: true,
			priority: false
		});
	});
});

describe('reconcile', () => {
	const issue = (number: number, labels: string[] = []): Issue => ({
		number,
		body: `${MARKER}\nold`,
		labels: labels.map((name) => ({ name }))
	});
	const due = { due: true, priority: true, reasons: ['r'] } as const;

	it('opens one labelled issue when none is open', () => {
		expect(reconcile(due, [{ number: 1, body: 'unrelated', labels: [] }])).toEqual([
			{ kind: 'create', body: expect.stringContaining('- r'), labels: [PRIORITY_LABEL] }
		]);
	});

	it('keeps the oldest marked issue and closes duplicates from parallel runs', () => {
		expect(reconcile({ ...due, priority: false }, [issue(9), issue(4, [PRIORITY_LABEL])])).toEqual([
			{
				kind: 'update',
				number: 4,
				body: expect.stringContaining('- r'),
				removeLabel: PRIORITY_LABEL
			},
			{ kind: 'close', number: 9 }
		]);
	});

	it('closes every marked issue once no release is due', () => {
		expect(reconcile({ due: false }, [issue(4), issue(9)])).toEqual([
			{ kind: 'close', number: 4 },
			{ kind: 'close', number: 9 }
		]);
	});
});
