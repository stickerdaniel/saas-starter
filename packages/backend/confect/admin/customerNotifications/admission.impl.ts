import { FunctionImpl, GroupImpl } from '../../_generated/server';
import * as DateTime from 'effect/DateTime';
import * as Duration from 'effect/Duration';
import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';
import * as Schema from 'effect/Schema';
import { components } from '../../../convex/_generated/api';
import type { Doc, Id } from '../../../convex/_generated/dataModel';
import {
	env,
	type DatabaseReader,
	type QueryCtx as ConvexQueryCtx
} from '../../../convex/_generated/server';
import refs from '../../_generated/refs';
import { MutationCtx, QueryCtx, Scheduler } from '../../_generated/services';
import { readFounderEmailActiveSince } from '../../emails/founderEmailConfig';
import {
	FOUNDER_CANCELLATION_DELAY_MS,
	FOUNDER_CANCELLATION_MAX_OBSERVATION_AGE_MS
} from '../../emails/helpers';
import type { Current } from './billing';
import admission from './admission.spec';
import {
	cancellationDue,
	endDue,
	hasNews,
	mustWait,
	resumedCancellations,
	startDue,
	timesOf
} from './due';
import { cancellationEpisode, lostEpisode, newCustomerEpisode } from './ledger';

/**
 * Admission turns billing reads into ledger rows. Every webhook delivery reads
 * again, Svix redelivers whenever an acknowledgement is lost, and the daily check
 * reads once more, so admission is idempotent on each episode key: an existing
 * row is joined, never rescheduled, and its frozen facts are never rewritten.
 * `due.ts` holds the rules for what the ledger still owes.
 *
 * A row is written whether or not any admin wants the email.
 *
 * Nothing is written while `AUTUMN_WEBHOOK_SECRET` is unset, which pauses the
 * emails even for a delivery that verified before the pause, and nothing for a
 * user that no longer exists, so a read racing the account deletion leaves no row.
 */

const signupSchema = Schema.Struct({
	createdAt: Schema.Number.check(Schema.makeFilter((createdAt) => !Number.isNaN(createdAt)))
});

type NewRow = Pick<
	Doc<'customerNotifications'>,
	'userId' | 'kind' | 'episodeKey' | 'billing' | 'request' | 'observedAt' | 'sendAt'
>;

/** The newest rows of one customer. A year with a paid plan adds one or two. */
const LEDGER_SCAN = 20;

const ledgerRows = (db: DatabaseReader, userId: string) =>
	Effect.promise(() =>
		db
			.query('customerNotifications')
			.withIndex('by_user', (q) => q.eq('userId', userId))
			.order('desc')
			.take(LEDGER_SCAN)
	);

const findUser = (ctx: Pick<ConvexQueryCtx, 'runQuery'>, userId: string): Effect.Effect<unknown> =>
	Effect.promise(() =>
		ctx.runQuery(components.betterAuth.adapter.findOne, {
			model: 'user',
			where: [{ field: '_id', operator: 'eq', value: userId }],
			select: ['createdAt']
		})
	);

const scheduleSender = (
	kind: NewRow['kind'],
	sendAt: DateTime.DateTime,
	args: { notificationId: Id<'customerNotifications'> }
) =>
	Effect.gen(function* () {
		const scheduler = yield* Scheduler;
		switch (kind) {
			case 'new_customer':
				return yield* scheduler.runAt(
					sendAt,
					refs.internal.admin.customerNotifications.send.sendNewCustomer,
					args
				);
			case 'cancellation':
				return yield* scheduler.runAt(
					sendAt,
					refs.internal.admin.customerNotifications.send.sendCancellation,
					args
				);
			case 'lost':
				return yield* scheduler.runAt(
					sendAt,
					refs.internal.admin.customerNotifications.send.sendLostCustomer,
					args
				);
		}
	});

/** Insert the episode's row and schedule its sender, unless the episode already has a row. */
const admitEpisode = (row: NewRow) =>
	Effect.gen(function* () {
		const ctx = yield* MutationCtx;
		const existing = yield* Effect.promise(() =>
			ctx.db
				.query('customerNotifications')
				.withIndex('by_kind_and_episode', (q) =>
					q.eq('kind', row.kind).eq('episodeKey', row.episodeKey)
				)
				.first()
		);
		if (existing) return;

		const notificationId = yield* Effect.promise(() =>
			ctx.db.insert('customerNotifications', { ...row, status: 'scheduled' })
		);
		const scheduledFnId = yield* scheduleSender(row.kind, DateTime.makeUnsafe(row.sendAt), {
			notificationId
		});
		yield* Effect.promise(() =>
			ctx.db.patch('customerNotifications', notificationId, { scheduledFnId })
		);
	});

/**
 * Open the founder cancellation email for a scheduled cancellation observed within
 * {@link FOUNDER_CANCELLATION_MAX_OBSERVATION_AGE_MS} of it, while a contact person
 * is set and when the email's switch was already on at the cancellation: switching
 * it on asks nobody who cancelled before.
 * It goes to the account's address at admission, an hour after the cancellation or
 * at once when observed later. Keyed by `canceledAt`, so repeated observations
 * share it and a re-cancel opens another. Its send reads Autumn again first, so
 * admission never withdraws it.
 */
const admitFounderCancellation = (userId: string, current: Current | null, observedAt: number) =>
	Effect.gen(function* () {
		const cancellation = current?.scheduledCancellation;
		if (!cancellation) return;
		if (observedAt - cancellation.canceledAt > FOUNDER_CANCELLATION_MAX_OBSERVATION_AGE_MS) return;
		const ctx = yield* MutationCtx;
		const activeSince = yield* Effect.promise(() =>
			readFounderEmailActiveSince(ctx.db, 'cancellation')
		);
		if (activeSince === undefined || activeSince > cancellation.canceledAt) return;

		const dedupeKey = String(cancellation.canceledAt);
		const existing = yield* Effect.promise(() =>
			ctx.db
				.query('founderEmailSends')
				.withIndex('by_userId_and_email_and_dedupeKey', (q) =>
					q.eq('userId', userId).eq('email', 'cancellation').eq('dedupeKey', dedupeKey)
				)
				.unique()
		);
		if (existing) return;

		const user = yield* Effect.promise(
			() =>
				ctx.runQuery(components.betterAuth.adapter.findOne, {
					model: 'user',
					where: [{ field: '_id', operator: 'eq', value: userId }]
				}) as Promise<{ email: string } | null>
		);
		if (!user) return;

		const sendId = yield* Effect.promise(() =>
			ctx.db.insert('founderEmailSends', {
				userId,
				email: 'cancellation',
				dedupeKey,
				recipientEmail: user.email,
				status: 'scheduled',
				createdAt: Date.now()
			})
		);
		const scheduler = yield* Scheduler;
		const scheduledFnId = yield* scheduler.runAt(
			DateTime.makeUnsafe(
				Math.max(observedAt, cancellation.canceledAt + FOUNDER_CANCELLATION_DELAY_MS)
			),
			refs.internal.emails.founderEmailBilling.resolveFounderCancellationBilling,
			{ sendId, userId, attempt: 1 }
		);
		yield* Effect.promise(() => ctx.db.patch('founderEmailSends', sendId, { scheduledFnId }));
	});

export default GroupImpl.make(admission).pipe(
	Layer.provide([
		/**
		 * Admit the paid periods of one customer, oldest first: a `new_customer` row
		 * for each start, a `cancellation` row for a scheduled cancellation, and a
		 * `lost` row for each end no cancellation email announced. Reports whether an
		 * email waits for a later read.
		 */
		FunctionImpl.make(
			admission,
			'admitHistory',
			({ userId, periods, chargesUnread, trigger, observedAt }) =>
				Effect.gen(function* () {
					if (!env.AUTUMN_WEBHOOK_SECRET) return { waiting: false };
					const ctx = yield* MutationCtx;
					const user = yield* findUser(ctx, userId);
					if (user === null) return { waiting: false };
					const { createdAt: signupAt } = yield* Schema.decodeUnknownEffect(signupSchema)(
						user
					).pipe(Effect.orDie);
					const rows = yield* ledgerRows(ctx.db, userId);
					const now = Date.now();
					const read = { userId, trigger, observedAt };
					let waiting = false;

					for (const [index, period] of periods.entries()) {
						const times = timesOf(period);
						const { startedAt, billing } = period;
						const { firstPayment: anchor, planEnd } = billing;
						const frozen = { userId, billing, observedAt };
						const episode = { userId, signupAt, anchor, now };

						if (startDue(rows, times, read)) {
							const previousEndedAt = periods[index - 1]?.billing.planEnd?.endedAt;
							yield* admitEpisode({
								...frozen,
								...(previousEndedAt !== undefined && {
									billing: { ...billing, previousEndedAt }
								}),
								kind: 'new_customer',
								...newCustomerEpisode({
									userId,
									signupAt,
									firstPayment: anchor,
									...(previousEndedAt !== undefined && {
										returned: { startedAt, previousEndedAt }
									}),
									now
								})
							});
						}

						for (const row of resumedCancellations(rows, times, read)) {
							yield* Effect.promise(() =>
								ctx.db.patch('customerNotifications', row._id, { resumedAt: observedAt })
							);
						}

						const canceled = cancellationDue(rows, times, read);
						if (!canceled && !endDue(rows, times, read)) continue;
						if (mustWait(times, chargesUnread, read)) {
							waiting = true;
						} else if (planEnd) {
							yield* admitEpisode({
								...frozen,
								kind: 'lost',
								...lostEpisode({ ...episode, startedAt, endedAt: planEnd.endedAt })
							});
						} else if (times.canceledAt !== undefined) {
							yield* admitEpisode({
								...frozen,
								kind: 'cancellation',
								...cancellationEpisode({ ...episode, canceledAt: times.canceledAt })
							});
						}
					}
					return { waiting };
				})
		),
		/**
		 * Admit a webhook's customer read, in its request: open the founder
		 * cancellation email and start the read of the plan history, which admits the
		 * admin emails.
		 */
		FunctionImpl.make(admission, 'admitObservation', ({ userId, current, observedAt }) =>
			Effect.gen(function* () {
				if (!env.AUTUMN_WEBHOOK_SECRET) return null;
				if ((yield* findUser(yield* MutationCtx, userId)) === null) return null;
				yield* admitFounderCancellation(userId, current, observedAt);
				yield* (yield* Scheduler).runAfter(
					Duration.zero,
					refs.internal.admin.customerNotifications.observe.observeCustomer,
					{ userId, trigger: 'webhook', attempt: 1 }
				);
				return null;
			})
		),
		/** The customers with an account for whom `admitHistory` would write something. */
		FunctionImpl.make(admission, 'customersWithNews', ({ customers, trigger, observedAt }) =>
			Effect.gen(function* () {
				if (!env.AUTUMN_WEBHOOK_SECRET) return [];
				const ctx = yield* QueryCtx;
				const found: string[] = [];
				for (const { userId, periods } of customers) {
					const rows = yield* ledgerRows(ctx.db, userId);
					if (!hasNews(rows, periods, { userId, trigger, observedAt })) continue;
					if ((yield* findUser(ctx, userId)) !== null) found.push(userId);
				}
				return found;
			})
		)
	]),
	GroupImpl.finalize
);
