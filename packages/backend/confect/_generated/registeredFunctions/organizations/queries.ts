import { ConvexFunctionDefinitions, RegisteredConvexFunction, type RegisteredFunctions } from "@confect/server";
import tableNames from "../../tableNames";
import groupLayer from "../../../organizations/queries.impl";
import rootDependencies from "../../../dependencies";

const forward = <Ctx, Args, Returns>(handler: (ctx: Ctx, args: Args) => Promise<Returns>) => (ctx: Ctx, args: Args) => handler(ctx, args);

const definitions = ConvexFunctionDefinitions.buildForGroup<typeof import("../../../organizations/queries.spec")["default"]>(tableNames, groupLayer, { all: rootDependencies });

/**
 * Registration tree consumed by the generated Convex entry point. Implement
 * handlers with `FunctionImpl.make` from `confect/_generated/server`. To invoke
 * a function, pass a leaf from `confect/_generated/refs` to a client or runner
 * rather than importing this tree.
 *
 * @internal
 */
export default {
["current"]: RegisteredConvexFunction.register({ ...definitions["current"], handler: forward(definitions["current"].handler) }),
["detail"]: RegisteredConvexFunction.register({ ...definitions["detail"], handler: forward(definitions["detail"].handler) }),
["invitation"]: RegisteredConvexFunction.register({ ...definitions["invitation"], handler: forward(definitions["invitation"].handler) }),
["overview"]: RegisteredConvexFunction.register({ ...definitions["overview"], handler: forward(definitions["overview"].handler) }),
} as RegisteredFunctions.FromGroupSpec<typeof import("../../../organizations/queries.spec")["default"]>;
