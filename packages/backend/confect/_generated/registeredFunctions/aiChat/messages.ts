import { ConvexFunctionDefinitions, RegisteredConvexFunction, type RegisteredFunctions } from "@confect/server";
import tableNames from "../../tableNames";
import groupLayer from "../../../aiChat/messages.impl";
import rootDependencies from "../../../dependencies";

const forward = <Ctx, Args, Returns>(handler: (ctx: Ctx, args: Args) => Promise<Returns>) => (ctx: Ctx, args: Args) => handler(ctx, args);

const definitions = ConvexFunctionDefinitions.buildForGroup<typeof import("../../../aiChat/messages.spec")["default"]>(tableNames, groupLayer, { all: rootDependencies });

/**
 * Registration tree consumed by the generated Convex entry point. Implement
 * handlers with `FunctionImpl.make` from `confect/_generated/server`. To invoke
 * a function, pass a leaf from `confect/_generated/refs` to a client or runner
 * rather than importing this tree.
 *
 * @internal
 */
export default {
["admitOutageTurn"]: RegisteredConvexFunction.register({ ...definitions["admitOutageTurn"], handler: forward(definitions["admitOutageTurn"].handler) }),
["createAIResponse"]: RegisteredConvexFunction.register({ ...definitions["createAIResponse"], handler: forward(definitions["createAIResponse"].handler) }),
["getFileMetadataBatch"]: RegisteredConvexFunction.register({ ...definitions["getFileMetadataBatch"], handler: forward(definitions["getFileMetadataBatch"].handler) }),
["listMessages"]: RegisteredConvexFunction.register({ ...definitions["listMessages"], handler: forward(definitions["listMessages"].handler) }),
["retryReply"]: RegisteredConvexFunction.register({ ...definitions["retryReply"], handler: forward(definitions["retryReply"].handler) }),
["sendMessage"]: RegisteredConvexFunction.register({ ...definitions["sendMessage"], handler: forward(definitions["sendMessage"].handler) }),
["stopReply"]: RegisteredConvexFunction.register({ ...definitions["stopReply"], handler: forward(definitions["stopReply"].handler) }),
} as RegisteredFunctions.FromGroupSpec<typeof import("../../../aiChat/messages.spec")["default"]>;
