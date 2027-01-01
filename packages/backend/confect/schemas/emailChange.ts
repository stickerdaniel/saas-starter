import * as Schema from 'effect/Schema';

/** `approval` belongs to the current address, `confirmation` to the new one. */
export const EmailChangeStep = Schema.Literals(['approval', 'confirmation']);
export type EmailChangeStep = typeof EmailChangeStep.Type;

/** Why a link was not carried out. Only `OTHER_ACCOUNT` leaves it usable. */
export type EmailChangeRejection = 'INVALID_TOKEN' | 'OTHER_ACCOUNT' | 'USER_ALREADY_EXISTS';
