import { ConvexFunctionDefinitions, RegisteredConvexFunction, type RegisteredFunctions } from "@confect/server";
import tableNames from "../../../tableNames";
import groupLayer from "../../../../admin/notificationPreferences/index.impl";
import rootDependencies from "../../../../dependencies";

const forward = <Ctx, Args, Returns>(handler: (ctx: Ctx, args: Args) => Promise<Returns>) => (ctx: Ctx, args: Args) => handler(ctx, args);

const definitions = ConvexFunctionDefinitions.buildForGroup<typeof import("../../../../admin/notificationPreferences/index.spec")["default"]>(tableNames, groupLayer, { all: rootDependencies });

/**
 * Registration tree consumed by the generated Convex entry point. Implement
 * handlers with `FunctionImpl.make` from `confect/_generated/server`. To invoke
 * a function, pass a leaf from `confect/_generated/refs` to a client or runner
 * rather than importing this tree.
 *
 * @internal
 */
export default {
["addCustomEmail"]: RegisteredConvexFunction.register({ ...definitions["addCustomEmail"], handler: forward(definitions["addCustomEmail"].handler) }),
["getJourneyRecipients"]: RegisteredConvexFunction.register({ ...definitions["getJourneyRecipients"], handler: forward(definitions["getJourneyRecipients"].handler) }),
["getNotificationRecipientCount"]: RegisteredConvexFunction.register({ ...definitions["getNotificationRecipientCount"], handler: forward(definitions["getNotificationRecipientCount"].handler) }),
["getRecipientsForNotificationType"]: RegisteredConvexFunction.register({ ...definitions["getRecipientsForNotificationType"], handler: forward(definitions["getRecipientsForNotificationType"].handler) }),
["listNotificationRecipients"]: RegisteredConvexFunction.register({ ...definitions["listNotificationRecipients"], handler: forward(definitions["listNotificationRecipients"].handler) }),
["removeCustomEmail"]: RegisteredConvexFunction.register({ ...definitions["removeCustomEmail"], handler: forward(definitions["removeCustomEmail"].handler) }),
["resolveNotificationRecipientsLastPage"]: RegisteredConvexFunction.register({ ...definitions["resolveNotificationRecipientsLastPage"], handler: forward(definitions["resolveNotificationRecipientsLastPage"].handler) }),
["syncAllAdminPreferences"]: RegisteredConvexFunction.register({ ...definitions["syncAllAdminPreferences"], handler: forward(definitions["syncAllAdminPreferences"].handler) }),
["updatePreference"]: RegisteredConvexFunction.register({ ...definitions["updatePreference"], handler: forward(definitions["updatePreference"].handler) }),
["updatePreferences"]: RegisteredConvexFunction.register({ ...definitions["updatePreferences"], handler: forward(definitions["updatePreferences"].handler) }),
} as RegisteredFunctions.FromGroupSpec<typeof import("../../../../admin/notificationPreferences/index.spec")["default"]>;
