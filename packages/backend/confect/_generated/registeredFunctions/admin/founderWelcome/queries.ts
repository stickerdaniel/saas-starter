import { ConvexFunctionDefinitions, RegisteredConvexFunction, type RegisteredFunctions } from "@confect/server";
import tableNames from "../../../tableNames";
import groupLayer from "../../../../admin/founderWelcome/queries.impl";
import rootDependencies from "../../../../dependencies";

const forward = <Ctx, Args, Returns>(handler: (ctx: Ctx, args: Args) => Promise<Returns>) => (ctx: Ctx, args: Args) => handler(ctx, args);

const definitions = ConvexFunctionDefinitions.buildForGroup<typeof import("../../../../admin/founderWelcome/queries.spec")["default"]>(tableNames, groupLayer, { all: rootDependencies });

/**
 * Registration tree consumed by the generated Convex entry point. Implement
 * handlers with `FunctionImpl.make` from `confect/_generated/server`. To invoke
 * a function, pass a leaf from `confect/_generated/refs` to a client or runner
 * rather than importing this tree.
 *
 * @internal
 */
export default {
["getFounderEmailSettings"]: RegisteredConvexFunction.register({ ...definitions["getFounderEmailSettings"], handler: forward(definitions["getFounderEmailSettings"].handler) }),
["getFounderWelcomeConfig"]: RegisteredConvexFunction.register({ ...definitions["getFounderWelcomeConfig"], handler: forward(definitions["getFounderWelcomeConfig"].handler) }),
["getFounderWelcomeConfigInternal"]: RegisteredConvexFunction.register({ ...definitions["getFounderWelcomeConfigInternal"], handler: forward(definitions["getFounderWelcomeConfigInternal"].handler) }),
} as RegisteredFunctions.FromGroupSpec<typeof import("../../../../admin/founderWelcome/queries.spec")["default"]>;
