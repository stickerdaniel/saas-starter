import { ConvexFunctionDefinitions, RegisteredConvexFunction, type RegisteredFunctions } from "@confect/server";
import tableNames from "../../tableNames";
import groupLayer from "../../../support/migration.impl";
import rootDependencies from "../../../dependencies";

const forward = <Ctx, Args, Returns>(handler: (ctx: Ctx, args: Args) => Promise<Returns>) => (ctx: Ctx, args: Args) => handler(ctx, args);

const definitions = ConvexFunctionDefinitions.buildForGroup<typeof import("../../../support/migration.spec")["default"]>(tableNames, groupLayer, { all: rootDependencies });

/**
 * Registration tree consumed by the generated Convex entry point. Implement
 * handlers with `FunctionImpl.make` from `confect/_generated/server`. To invoke
 * a function, pass a leaf from `confect/_generated/refs` to a client or runner
 * rather than importing this tree.
 *
 * @internal
 */
export default {
["claimLegacyThreads"]: RegisteredConvexFunction.register({ ...definitions["claimLegacyThreads"], handler: forward(definitions["claimLegacyThreads"].handler) }),
["migrateAnonymousTickets"]: RegisteredConvexFunction.register({ ...definitions["migrateAnonymousTickets"], handler: forward(definitions["migrateAnonymousTickets"].handler) }),
["linkVisitor"]: RegisteredConvexFunction.register({ ...definitions["linkVisitor"], handler: forward(definitions["linkVisitor"].handler) }),
["moveHistory"]: RegisteredConvexFunction.register({ ...definitions["moveHistory"], handler: forward(definitions["moveHistory"].handler) }),
} as RegisteredFunctions.FromGroupSpec<typeof import("../../../support/migration.spec")["default"]>;
