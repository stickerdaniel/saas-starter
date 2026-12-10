import type { GenericQueryCtx } from 'convex/server';
import * as Effect from 'effect/Effect';
import * as Option from 'effect/Option';
import * as Schema from 'effect/Schema';
import { components } from '../../convex/_generated/api';
import type { DataModel } from '../../convex/_generated/dataModel';
import { isClosed } from '../account/lifecycle';
import { OrganizationRefusal } from '../errorCodecs';
import type { OrganizationRole } from './schemas';

export type ComponentReader = Pick<GenericQueryCtx<DataModel>, 'runQuery' | 'auth'>;

const NullableString = Schema.optionalKey(Schema.NullOr(Schema.String));

export const MemberRow = Schema.Struct({
	_id: Schema.String,
	organizationId: Schema.String,
	userId: Schema.String,
	role: Schema.String,
	createdAt: Schema.Number
});
export type MemberRow = typeof MemberRow.Type;

export const OrganizationRow = Schema.Struct({
	_id: Schema.String,
	name: Schema.String,
	slug: Schema.String,
	logo: NullableString,
	createdAt: Schema.Number
});

export const InvitationRow = Schema.Struct({
	_id: Schema.String,
	organizationId: Schema.String,
	email: Schema.String,
	role: NullableString,
	status: Schema.String,
	expiresAt: Schema.Number,
	inviterId: Schema.String
});

export const UserRow = Schema.Struct({
	_id: Schema.String,
	name: Schema.String,
	email: Schema.String,
	image: NullableString,
	closedAt: Schema.optionalKey(Schema.NullOr(Schema.Number))
});

const SessionRow = Schema.Struct({
	userId: Schema.String,
	impersonatedBy: NullableString,
	activeOrganizationId: NullableString
});

const Page = Schema.Struct({
	page: Schema.Array(Schema.Unknown),
	isDone: Schema.Boolean,
	continueCursor: Schema.String
});

const PAGE_SIZE = 200;

type Where = { field: string; operator: 'eq'; value: string };
export const eq = (field: string, value: string): Where => ({ field, operator: 'eq', value });

const decode = <S extends Schema.Decoder<unknown>>(schema: S, input: unknown) =>
	Schema.decodeUnknownEffect(schema)(input).pipe(Effect.orDie);

export const findRow = <S extends Schema.Decoder<unknown>>(
	ctx: Pick<ComponentReader, 'runQuery'>,
	model: 'member' | 'organization' | 'user' | 'session' | 'invitation',
	where: readonly Where[],
	schema: S
) =>
	Effect.promise(() =>
		ctx.runQuery(components.betterAuth.adapter.findOne, { model, where: [...where] })
	).pipe(
		Effect.flatMap((row: unknown) =>
			row === null ? Effect.succeed(Option.none()) : Effect.map(decode(schema, row), Option.some)
		)
	);

export const allRows = <S extends Schema.Decoder<unknown>>(
	ctx: Pick<ComponentReader, 'runQuery'>,
	model: 'member' | 'invitation',
	where: readonly Where[],
	schema: S
) =>
	Effect.gen(function* () {
		const rows: unknown[] = [];
		let cursor: string | null = null;
		for (;;) {
			const result = yield* Effect.promise(() =>
				ctx.runQuery(components.betterAuth.adapter.findMany, {
					model,
					where: [...where],
					paginationOpts: { cursor, numItems: PAGE_SIZE }
				})
			).pipe(Effect.flatMap((page: unknown) => decode(Page, page)));
			rows.push(...result.page);
			if (result.isDone) return yield* decode(Schema.Array(schema), rows);
			cursor = result.continueCursor;
		}
	});

export const roleList = (role: string) => role.split(',').map((part) => part.trim());

export const hasRole = (member: Pick<MemberRow, 'role'>, roles: readonly OrganizationRole[]) =>
	roleList(member.role).some((role) => roles.some((wanted) => wanted === role));

const refuse = (code: OrganizationRefusal['code']) =>
	Effect.fail(new OrganizationRefusal({ code }));

export const membershipOf = (
	ctx: Pick<ComponentReader, 'runQuery'>,
	organizationId: string,
	userId: string
) =>
	findRow(ctx, 'member', [eq('organizationId', organizationId), eq('userId', userId)], MemberRow);

export const requireOrganizationMember = (
	ctx: Pick<ComponentReader, 'runQuery'>,
	userId: string,
	organizationId: string,
	roles?: readonly OrganizationRole[]
) =>
	Effect.gen(function* () {
		const member = yield* membershipOf(ctx, organizationId, userId);
		if (Option.isNone(member)) return yield* refuse('USER_IS_NOT_A_MEMBER_OF_THE_ORGANIZATION');
		if (roles && !hasRole(member.value, roles)) return yield* refuse('ORGANIZATION_ROLE_REQUIRED');
		return member.value;
	});

export const callerSession = (ctx: ComponentReader) =>
	Effect.gen(function* () {
		const sessionId = (yield* Effect.promise(() => ctx.auth.getUserIdentity()))?.sessionId;
		if (typeof sessionId !== 'string') return Option.none();
		return yield* findRow(ctx, 'session', [eq('_id', sessionId)], SessionRow);
	});

export const activeMembership = (ctx: ComponentReader, userId: string) =>
	Effect.gen(function* () {
		const session = yield* callerSession(ctx);
		const organizationId = Option.flatMapNullishOr(session, (row) => row.activeOrganizationId);
		if (Option.isNone(organizationId)) return Option.none<MemberRow>();
		return yield* membershipOf(ctx, organizationId.value, userId);
	});

const organizationMembers = (ctx: Pick<ComponentReader, 'runQuery'>, organizationId: string) =>
	allRows(ctx, 'member', [eq('organizationId', organizationId)], MemberRow);

const hasOpenOwner = (
	ctx: Pick<ComponentReader, 'runQuery'>,
	members: readonly MemberRow[],
	excludedUserId?: string
) =>
	Effect.gen(function* () {
		for (const owner of members) {
			if (owner.userId === excludedUserId || !hasRole(owner, ['owner'])) continue;
			const user = yield* findRow(ctx, 'user', [eq('_id', owner.userId)], UserRow);
			if (Option.isSome(user) && !isClosed(user.value)) return true;
		}
		return false;
	});

export const assertOpenOwner = (ctx: Pick<ComponentReader, 'runQuery'>, organizationId: string) =>
	Effect.gen(function* () {
		const members = yield* organizationMembers(ctx, organizationId);
		if (members.length <= 1 || (yield* hasOpenOwner(ctx, members))) return;
		return yield* refuse('OPEN_OWNER_REQUIRED');
	});

export const isSoleOpenOwner = (ctx: Pick<ComponentReader, 'runQuery'>, userId: string) =>
	Effect.gen(function* () {
		const memberships = yield* allRows(ctx, 'member', [eq('userId', userId)], MemberRow);
		for (const membership of memberships) {
			if (!hasRole(membership, ['owner'])) continue;
			const members = yield* organizationMembers(ctx, membership.organizationId);
			if (members.length > 1 && !(yield* hasOpenOwner(ctx, members, userId))) return true;
		}
		return false;
	});
