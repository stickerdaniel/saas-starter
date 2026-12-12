import { FunctionSpec, GroupSpec } from '@confect/core';
import * as Schema from 'effect/Schema';
import { OrganizationRefusalCodec, RateLimitedCodec } from '../errorCodecs';
import RequireUser from '../middleware/RequireUser.spec';
import { OrganizationRole } from './schemas';

const OrganizationArgs = () => ({ organizationId: Schema.String });
const MemberArgs = () => ({ organizationId: Schema.String, memberId: Schema.String });
const InvitationArgs = () => ({ invitationId: Schema.String });

export default GroupSpec.make()
	.addFunction(
		FunctionSpec.publicMutation({
			name: 'acceptInvitation',
			args: InvitationArgs,
			returns: () => Schema.Struct({ organizationId: Schema.String }),
			error: () => OrganizationRefusalCodec
		}).middleware(RequireUser)
	)
	.addFunction(
		FunctionSpec.publicMutation({
			name: 'cancelInvitation',
			args: InvitationArgs,
			returns: () => Schema.Null,
			error: () => OrganizationRefusalCodec
		}).middleware(RequireUser)
	)
	.addFunction(
		FunctionSpec.publicMutation({
			name: 'create',
			args: () => ({
				name: Schema.String,
				slug: Schema.String,
				logo: Schema.optionalKey(Schema.String)
			}),
			returns: () => Schema.Struct({ organizationId: Schema.String }),
			error: () => OrganizationRefusalCodec
		}).middleware(RequireUser)
	)
	.addFunction(
		FunctionSpec.publicMutation({
			name: 'invite',
			args: () => ({
				organizationId: Schema.String,
				email: Schema.String,
				role: OrganizationRole,
				resend: Schema.optionalKey(Schema.Boolean)
			}),
			returns: () => Schema.Struct({ invitationId: Schema.String }),
			error: () => Schema.Union([OrganizationRefusalCodec, RateLimitedCodec])
		}).middleware(RequireUser)
	)
	.addFunction(
		FunctionSpec.publicMutation({
			name: 'leave',
			args: OrganizationArgs,
			returns: () => Schema.Null,
			error: () => OrganizationRefusalCodec
		}).middleware(RequireUser)
	)
	.addFunction(
		FunctionSpec.publicMutation({
			name: 'rejectInvitation',
			args: InvitationArgs,
			returns: () => Schema.Null,
			error: () => OrganizationRefusalCodec
		}).middleware(RequireUser)
	)
	.addFunction(
		FunctionSpec.publicMutation({
			name: 'remove',
			args: OrganizationArgs,
			returns: () => Schema.Null,
			error: () => OrganizationRefusalCodec
		}).middleware(RequireUser)
	)
	.addFunction(
		FunctionSpec.publicMutation({
			name: 'removeMember',
			args: MemberArgs,
			returns: () => Schema.Null,
			error: () => OrganizationRefusalCodec
		}).middleware(RequireUser)
	)
	.addFunction(
		FunctionSpec.publicMutation({
			name: 'setActive',
			args: () => ({ organizationId: Schema.NullOr(Schema.String) }),
			returns: () => Schema.Null,
			error: () => OrganizationRefusalCodec
		}).middleware(RequireUser)
	)
	.addFunction(
		FunctionSpec.publicMutation({
			name: 'update',
			args: () => ({
				organizationId: Schema.String,
				name: Schema.optionalKey(Schema.String),
				slug: Schema.optionalKey(Schema.String),
				logo: Schema.optionalKey(Schema.NullOr(Schema.String))
			}),
			returns: () => Schema.Null,
			error: () => OrganizationRefusalCodec
		}).middleware(RequireUser)
	)
	.addFunction(
		FunctionSpec.publicMutation({
			name: 'updateMemberRole',
			args: () => ({ ...MemberArgs(), role: OrganizationRole }),
			returns: () => Schema.Null,
			error: () => OrganizationRefusalCodec
		}).middleware(RequireUser)
	);
