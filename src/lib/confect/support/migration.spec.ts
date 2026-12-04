import { FunctionSpec, GroupSpec } from '@confect/core';
import * as Schema from 'effect/Schema';
import { SupportRefusalCodec } from '../errorCodecs';
import VisitorAccess from '../middleware/VisitorAccess.spec';
import { LegacyClaimArgsSchema, VisitorLinkArgsSchema } from './schemas';

const MigratedSchema = Schema.Struct({ migratedCount: Schema.Number });

export default GroupSpec.make()
	.addFunction(
		FunctionSpec.publicMutation({
			name: 'claimLegacyThreads',
			args: () => LegacyClaimArgsSchema.fields,
			returns: () => MigratedSchema,
			error: () => SupportRefusalCodec
		}).middleware(VisitorAccess)
	)
	.addFunction(
		FunctionSpec.internalMutation({
			name: 'linkVisitor',
			args: () => VisitorLinkArgsSchema.fields,
			returns: () => MigratedSchema,
			error: () => SupportRefusalCodec
		})
	);
