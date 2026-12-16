import { ConvexFunctionDefinitions, RegisteredConvexFunction, type RegisteredFunctions } from "@confect/server";
import tableNames from "../../tableNames";
import groupLayer from "../../../organizations/provisioningMigration.impl";
import rootDependencies from "../../../dependencies";

const forward = <Ctx, Args, Returns>(handler: (ctx: Ctx, args: Args) => Promise<Returns>) => (ctx: Ctx, args: Args) => handler(ctx, args);

const definitions = ConvexFunctionDefinitions.buildForGroup<typeof import("../../../organizations/provisioningMigration.spec")["default"]>(tableNames, groupLayer, { all: rootDependencies });

/**
 * Registration tree consumed by the generated Convex entry point. Implement
 * handlers with `FunctionImpl.make` from `confect/_generated/server`. To invoke
 * a function, pass a leaf from `confect/_generated/refs` to a client or runner
 * rather than importing this tree.
 *
 * @internal
 */
export default {
["runPage"]: RegisteredConvexFunction.register({ ...definitions["runPage"], handler: forward(definitions["runPage"].handler) }),
["start"]: RegisteredConvexFunction.register({ ...definitions["start"], handler: forward(definitions["start"].handler) }),
["status"]: RegisteredConvexFunction.register({ ...definitions["status"], handler: forward(definitions["status"].handler) }),
} as RegisteredFunctions.FromGroupSpec<typeof import("../../../organizations/provisioningMigration.spec")["default"]>;
