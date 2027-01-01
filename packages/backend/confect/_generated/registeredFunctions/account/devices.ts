import { ConvexFunctionDefinitions, RegisteredConvexFunction, type RegisteredFunctions } from "@confect/server";
import tableNames from "../../tableNames";
import groupLayer from "../../../account/devices.impl";
import rootDependencies from "../../../dependencies";

const forward = <Ctx, Args, Returns>(handler: (ctx: Ctx, args: Args) => Promise<Returns>) => (ctx: Ctx, args: Args) => handler(ctx, args);

const definitions = ConvexFunctionDefinitions.buildForGroup<typeof import("../../../account/devices.spec")["default"]>(tableNames, groupLayer, { all: rootDependencies });

/**
 * Registration tree consumed by the generated Convex entry point. Implement
 * handlers with `FunctionImpl.make` from `confect/_generated/server`. To invoke
 * a function, pass a leaf from `confect/_generated/refs` to a client or runner
 * rather than importing this tree.
 *
 * @internal
 */
export default {
["list"]: RegisteredConvexFunction.register({ ...definitions["list"], handler: forward(definitions["list"].handler) }),
["signOut"]: RegisteredConvexFunction.register({ ...definitions["signOut"], handler: forward(definitions["signOut"].handler) }),
["signOutOthers"]: RegisteredConvexFunction.register({ ...definitions["signOutOthers"], handler: forward(definitions["signOutOthers"].handler) }),
} as RegisteredFunctions.FromGroupSpec<typeof import("../../../account/devices.spec")["default"]>;
