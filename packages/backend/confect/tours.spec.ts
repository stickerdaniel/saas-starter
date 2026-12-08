import { FunctionSpec, GroupSpec } from '@confect/core';
import * as Schema from 'effect/Schema';
import { UnauthenticatedCodec } from './errorCodecs';
import RequireUser from './middleware/RequireUser.spec';
import { TourId, TourOutcome, TourStatus, TourStepId } from './schemas/productTours';

export default GroupSpec.make()
	.addFunction(
		FunctionSpec.publicQuery({
			name: 'status',
			args: () => ({ tourId: TourId, expectedUserId: Schema.String }),
			returns: () => TourStatus,
			error: () => UnauthenticatedCodec
		}).middleware(RequireUser)
	)
	.addFunction(
		FunctionSpec.publicMutation({
			name: 'progress',
			args: () => ({ tourId: TourId, step: TourStepId, expectedUserId: Schema.String }),
			returns: () => Schema.Null,
			error: () => UnauthenticatedCodec
		}).middleware(RequireUser)
	)
	.addFunction(
		FunctionSpec.publicMutation({
			name: 'finish',
			args: () => ({ tourId: TourId, outcome: TourOutcome, expectedUserId: Schema.String }),
			returns: () => Schema.Null,
			error: () => UnauthenticatedCodec
		}).middleware(RequireUser)
	);
