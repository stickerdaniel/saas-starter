import { FunctionSpec, GroupSpec } from '@confect/core';
import * as Schema from 'effect/Schema';
import { OrganizationRefusalCodec } from '../errorCodecs';
import RequireMembership from '../middleware/RequireMembership.spec';
import RequireUser from '../middleware/RequireUser.spec';

const OrganizationSummary = Schema.Struct({
	id: Schema.String,
	name: Schema.String,
	slug: Schema.String,
	logo: Schema.NullOr(Schema.String)
});

const Overview = Schema.Struct({
	organizations: Schema.Array(
		Schema.Struct({ ...OrganizationSummary.fields, memberId: Schema.String, role: Schema.String })
	),
	activeOrganizationId: Schema.NullOr(Schema.String)
});

const Detail = Schema.Struct({
	organization: Schema.Struct({ ...OrganizationSummary.fields, createdAt: Schema.Number }),
	memberId: Schema.String,
	role: Schema.String,
	members: Schema.Array(
		Schema.Struct({
			id: Schema.String,
			userId: Schema.String,
			name: Schema.String,
			image: Schema.NullOr(Schema.String),
			email: Schema.NullOr(Schema.String),
			role: Schema.String,
			closed: Schema.Boolean,
			createdAt: Schema.Number
		})
	),
	invitations: Schema.Array(
		Schema.Struct({
			id: Schema.String,
			email: Schema.String,
			role: Schema.NullOr(Schema.String),
			expiresAt: Schema.Number,
			inviterId: Schema.String
		})
	)
});

const Invitation = Schema.Struct({
	id: Schema.String,
	organization: OrganizationSummary,
	inviterName: Schema.NullOr(Schema.String),
	role: Schema.NullOr(Schema.String),
	status: Schema.String,
	expiresAt: Schema.Number
});

export default GroupSpec.make()
	.addFunction(
		FunctionSpec.publicQuery({
			name: 'current',
			args: () => ({}),
			returns: () => Detail,
			error: () => OrganizationRefusalCodec
		})
			.middleware(RequireUser)
			.middleware(RequireMembership)
	)
	.addFunction(
		FunctionSpec.publicQuery({
			name: 'detail',
			args: () => ({ organizationId: Schema.String }),
			returns: () => Detail,
			error: () => OrganizationRefusalCodec
		}).middleware(RequireUser)
	)
	.addFunction(
		FunctionSpec.publicQuery({
			name: 'invitation',
			args: () => ({ invitationId: Schema.String }),
			returns: () => Invitation,
			error: () => OrganizationRefusalCodec
		}).middleware(RequireUser)
	)
	.addFunction(
		FunctionSpec.publicQuery({
			name: 'overview',
			args: () => ({}),
			returns: () => Overview,
			error: () => OrganizationRefusalCodec
		}).middleware(RequireUser)
	);
