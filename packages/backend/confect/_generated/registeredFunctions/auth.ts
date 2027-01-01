import { ConvexFunctionDefinitions, RegisteredConvexFunction, type RegisteredFunctions } from "@confect/server";
import tableNames from "../tableNames";
import groupLayer from "../../auth.impl";
import rootDependencies from "../../dependencies";

const forward = <Ctx, Args, Returns>(handler: (ctx: Ctx, args: Args) => Promise<Returns>) => (ctx: Ctx, args: Args) => handler(ctx, args);

const definitions = ConvexFunctionDefinitions.buildForGroup<typeof import("../../auth.spec")["default"]>(tableNames, groupLayer, { all: rootDependencies });

/**
 * Registration tree consumed by the generated Convex entry point. Implement
 * handlers with `FunctionImpl.make` from `confect/_generated/server`. To invoke
 * a function, pass a leaf from `confect/_generated/refs` to a client or runner
 * rather than importing this tree.
 *
 * @internal
 */
export default {
["getAvailableOAuthProviders"]: RegisteredConvexFunction.register({ ...definitions["getAvailableOAuthProviders"], handler: forward(definitions["getAvailableOAuthProviders"].handler) }),
["issuePasswordReset"]: RegisteredConvexFunction.register({ ...definitions["issuePasswordReset"], handler: forward(definitions["issuePasswordReset"].handler) }),
["completePasswordReset"]: RegisteredConvexFunction.register({ ...definitions["completePasswordReset"], handler: forward(definitions["completePasswordReset"].handler) }),
["commitPasswordChange"]: RegisteredConvexFunction.register({ ...definitions["commitPasswordChange"], handler: forward(definitions["commitPasswordChange"].handler) }),
["requestEmailChange"]: RegisteredConvexFunction.register({ ...definitions["requestEmailChange"], handler: forward(definitions["requestEmailChange"].handler) }),
["commitEmailChange"]: RegisteredConvexFunction.register({ ...definitions["commitEmailChange"], handler: forward(definitions["commitEmailChange"].handler) }),
["revokeSessions"]: RegisteredConvexFunction.register({ ...definitions["revokeSessions"], handler: forward(definitions["revokeSessions"].handler) }),
["revokeSessionTokens"]: RegisteredConvexFunction.register({ ...definitions["revokeSessionTokens"], handler: forward(definitions["revokeSessionTokens"].handler) }),
["onCreate"]: definitions["onCreate"].handler,
["onDelete"]: definitions["onDelete"].handler,
["onUpdate"]: definitions["onUpdate"].handler,
} as RegisteredFunctions.FromGroupSpec<typeof import("../../auth.spec")["default"]>;
