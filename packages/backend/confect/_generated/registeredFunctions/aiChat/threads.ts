import { ConvexFunctionDefinitions, RegisteredConvexFunction, type RegisteredFunctions } from "@confect/server";
import tableNames from "../../tableNames";
import groupLayer from "../../../aiChat/threads.impl";
import rootDependencies from "../../../dependencies";

const forward = <Ctx, Args, Returns>(handler: (ctx: Ctx, args: Args) => Promise<Returns>) => (ctx: Ctx, args: Args) => handler(ctx, args);

const definitions = ConvexFunctionDefinitions.buildForGroup<typeof import("../../../aiChat/threads.spec")["default"]>(tableNames, groupLayer, { all: rootDependencies });

/**
 * Registration tree consumed by the generated Convex entry point. Implement
 * handlers with `FunctionImpl.make` from `confect/_generated/server`. To invoke
 * a function, pass a leaf from `confect/_generated/refs` to a client or runner
 * rather than importing this tree.
 *
 * @internal
 */
export default {
["backfillThreadMetadata"]: RegisteredConvexFunction.register({ ...definitions["backfillThreadMetadata"], handler: forward(definitions["backfillThreadMetadata"].handler) }),
["createThread"]: RegisteredConvexFunction.register({ ...definitions["createThread"], handler: forward(definitions["createThread"].handler) }),
["deleteStaleWarmThreads"]: RegisteredConvexFunction.register({ ...definitions["deleteStaleWarmThreads"], handler: forward(definitions["deleteStaleWarmThreads"].handler) }),
["deleteThread"]: RegisteredConvexFunction.register({ ...definitions["deleteThread"], handler: forward(definitions["deleteThread"].handler) }),
["getOrCreateWarmThread"]: RegisteredConvexFunction.register({ ...definitions["getOrCreateWarmThread"], handler: forward(definitions["getOrCreateWarmThread"].handler) }),
["getWarmThread"]: RegisteredConvexFunction.register({ ...definitions["getWarmThread"], handler: forward(definitions["getWarmThread"].handler) }),
["listThreads"]: RegisteredConvexFunction.register({ ...definitions["listThreads"], handler: forward(definitions["listThreads"].handler) }),
["renameThread"]: RegisteredConvexFunction.register({ ...definitions["renameThread"], handler: forward(definitions["renameThread"].handler) }),
["setThreadTitleIfEmpty"]: RegisteredConvexFunction.register({ ...definitions["setThreadTitleIfEmpty"], handler: forward(definitions["setThreadTitleIfEmpty"].handler) }),
["updateThreadMetadata"]: RegisteredConvexFunction.register({ ...definitions["updateThreadMetadata"], handler: forward(definitions["updateThreadMetadata"].handler) }),
} as RegisteredFunctions.FromGroupSpec<typeof import("../../../aiChat/threads.spec")["default"]>;
