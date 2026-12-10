import { isAPIError } from 'better-auth/api';
import * as Effect from 'effect/Effect';
import {
	ORGANIZATION_REFUSAL_CODES,
	OrganizationRefusal,
	type OrganizationRefusalCode
} from '../errorCodecs';

const REFUSAL_CODES: ReadonlySet<string> = new Set(ORGANIZATION_REFUSAL_CODES);

const isRefusalCode = (code: unknown): code is OrganizationRefusalCode =>
	typeof code === 'string' && REFUSAL_CODES.has(code);

export const organizationRefusalCode = (error: unknown): OrganizationRefusalCode | undefined => {
	if (!isAPIError(error)) return undefined;
	const code: unknown = error.body?.code;
	return isRefusalCode(code) ? code : 'ORGANIZATION_ACTION_FAILED';
};

export const organizationApi = <A>(call: () => Promise<A>) =>
	Effect.tryPromise({ try: call, catch: (error) => error }).pipe(
		Effect.catch((error) => {
			const code = organizationRefusalCode(error);
			return code ? Effect.fail(new OrganizationRefusal({ code })) : Effect.die(error);
		})
	);
