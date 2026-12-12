import { ConvexFunctionDefinitions, RegisteredConvexFunction, type RegisteredFunctions } from "@confect/server";
import tableNames from "../../../tableNames";
import groupLayer from "../../../../admin/support/notifications.impl";
import rootDependencies from "../../../../dependencies";

const forward = <Ctx, Args, Returns>(handler: (ctx: Ctx, args: Args) => Promise<Returns>) => (ctx: Ctx, args: Args) => handler(ctx, args);

const definitions = ConvexFunctionDefinitions.buildForGroup<typeof import("../../../../admin/support/notifications.spec")["default"]>(tableNames, groupLayer, { all: rootDependencies });

/**
 * Registration tree consumed by the generated Convex entry point. Implement
 * handlers with `FunctionImpl.make` from `confect/_generated/server`. To invoke
 * a function, pass a leaf from `confect/_generated/refs` to a client or runner
 * rather than importing this tree.
 *
 * @internal
 */
export default {
["cancelPendingNotification"]: RegisteredConvexFunction.register({ ...definitions["cancelPendingNotification"], handler: forward(definitions["cancelPendingNotification"].handler) }),
["claimNotificationForSending"]: RegisteredConvexFunction.register({ ...definitions["claimNotificationForSending"], handler: forward(definitions["claimNotificationForSending"].handler) }),
["deletePendingNotification"]: RegisteredConvexFunction.register({ ...definitions["deletePendingNotification"], handler: forward(definitions["deletePendingNotification"].handler) }),
["getMessageContents"]: RegisteredConvexFunction.register({ ...definitions["getMessageContents"], handler: forward(definitions["getMessageContents"].handler) }),
["getNotificationTargetEmails"]: RegisteredConvexFunction.register({ ...definitions["getNotificationTargetEmails"], handler: forward(definitions["getNotificationTargetEmails"].handler) }),
["getRecentUserMessages"]: RegisteredConvexFunction.register({ ...definitions["getRecentUserMessages"], handler: forward(definitions["getRecentUserMessages"].handler) }),
["getSupportThread"]: RegisteredConvexFunction.register({ ...definitions["getSupportThread"], handler: forward(definitions["getSupportThread"].handler) }),
["listLegacyNotificationClaims"]: RegisteredConvexFunction.register({ ...definitions["listLegacyNotificationClaims"], handler: forward(definitions["listLegacyNotificationClaims"].handler) }),
["recoverNotificationClaim"]: RegisteredConvexFunction.register({ ...definitions["recoverNotificationClaim"], handler: forward(definitions["recoverNotificationClaim"].handler) }),
["reschedulePendingNotification"]: RegisteredConvexFunction.register({ ...definitions["reschedulePendingNotification"], handler: forward(definitions["reschedulePendingNotification"].handler) }),
["scheduleAdminNotification"]: RegisteredConvexFunction.register({ ...definitions["scheduleAdminNotification"], handler: forward(definitions["scheduleAdminNotification"].handler) }),
["sendPendingAdminNotification"]: RegisteredConvexFunction.register({ ...definitions["sendPendingAdminNotification"], handler: forward(definitions["sendPendingAdminNotification"].handler) }),
} as RegisteredFunctions.FromGroupSpec<typeof import("../../../../admin/support/notifications.spec")["default"]>;
