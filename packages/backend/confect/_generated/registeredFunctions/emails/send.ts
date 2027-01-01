import { ConvexFunctionDefinitions, RegisteredConvexFunction, type RegisteredFunctions } from "@confect/server";
import tableNames from "../../tableNames";
import groupLayer from "../../../emails/send.impl";
import rootDependencies from "../../../dependencies";

const forward = <Ctx, Args, Returns>(handler: (ctx: Ctx, args: Args) => Promise<Returns>) => (ctx: Ctx, args: Args) => handler(ctx, args);

const definitions = ConvexFunctionDefinitions.buildForGroup<typeof import("../../../emails/send.spec")["default"]>(tableNames, groupLayer, { all: rootDependencies });

/**
 * Registration tree consumed by the generated Convex entry point. Implement
 * handlers with `FunctionImpl.make` from `confect/_generated/server`. To invoke
 * a function, pass a leaf from `confect/_generated/refs` to a client or runner
 * rather than importing this tree.
 *
 * @internal
 */
export default {
["sendAdminReplyNotification"]: RegisteredConvexFunction.register({ ...definitions["sendAdminReplyNotification"], handler: forward(definitions["sendAdminReplyNotification"].handler) }),
["sendEmailChangeApproval"]: RegisteredConvexFunction.register({ ...definitions["sendEmailChangeApproval"], handler: forward(definitions["sendEmailChangeApproval"].handler) }),
["sendFounderWelcomeEmail"]: RegisteredConvexFunction.register({ ...definitions["sendFounderWelcomeEmail"], handler: forward(definitions["sendFounderWelcomeEmail"].handler) }),
["sendNewTicketAdminNotification"]: RegisteredConvexFunction.register({ ...definitions["sendNewTicketAdminNotification"], handler: forward(definitions["sendNewTicketAdminNotification"].handler) }),
["sendNewUserSignupNotification"]: RegisteredConvexFunction.register({ ...definitions["sendNewUserSignupNotification"], handler: forward(definitions["sendNewUserSignupNotification"].handler) }),
["sendOrganizationInvitationEmail"]: RegisteredConvexFunction.register({ ...definitions["sendOrganizationInvitationEmail"], handler: forward(definitions["sendOrganizationInvitationEmail"].handler) }),
["sendResetPasswordEmail"]: RegisteredConvexFunction.register({ ...definitions["sendResetPasswordEmail"], handler: forward(definitions["sendResetPasswordEmail"].handler) }),
["sendVerificationEmail"]: RegisteredConvexFunction.register({ ...definitions["sendVerificationEmail"], handler: forward(definitions["sendVerificationEmail"].handler) }),
} as RegisteredFunctions.FromGroupSpec<typeof import("../../../emails/send.spec")["default"]>;
