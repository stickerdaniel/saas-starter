import { ConvexFunctionDefinitions, RegisteredConvexFunction, type RegisteredFunctions } from "@confect/server";
import tableNames from "../../tableNames";
import groupLayer from "../../../admin/mutations.impl";
import rootDependencies from "../../../dependencies";

const forward = <Ctx, Args, Returns>(handler: (ctx: Ctx, args: Args) => Promise<Returns>) => (ctx: Ctx, args: Args) => handler(ctx, args);

const definitions = ConvexFunctionDefinitions.buildForGroup<typeof import("../../../admin/mutations.spec")["default"]>(tableNames, groupLayer, { all: rootDependencies });

/**
 * Registration tree consumed by the generated Convex entry point. Implement
 * handlers with `FunctionImpl.make` from `confect/_generated/server`. To invoke
 * a function, pass a leaf from `confect/_generated/refs` to a client or runner
 * rather than importing this tree.
 *
 * @internal
 */
export default {
["banUser"]: RegisteredConvexFunction.register({ ...definitions["banUser"], handler: forward(definitions["banUser"].handler) }),
["reopenAccount"]: RegisteredConvexFunction.register({ ...definitions["reopenAccount"], handler: forward(definitions["reopenAccount"].handler) }),
["revokeUserSessions"]: RegisteredConvexFunction.register({ ...definitions["revokeUserSessions"], handler: forward(definitions["revokeUserSessions"].handler) }),
["seedFirstAdmin"]: RegisteredConvexFunction.register({ ...definitions["seedFirstAdmin"], handler: forward(definitions["seedFirstAdmin"].handler) }),
["setUserRole"]: RegisteredConvexFunction.register({ ...definitions["setUserRole"], handler: forward(definitions["setUserRole"].handler) }),
["unbanUser"]: RegisteredConvexFunction.register({ ...definitions["unbanUser"], handler: forward(definitions["unbanUser"].handler) }),
} as RegisteredFunctions.FromGroupSpec<typeof import("../../../admin/mutations.spec")["default"]>;
