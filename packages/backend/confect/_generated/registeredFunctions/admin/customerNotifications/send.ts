import { ConvexFunctionDefinitions, RegisteredConvexFunction, type RegisteredFunctions } from "@confect/server";
import tableNames from "../../../tableNames";
import groupLayer from "../../../../admin/customerNotifications/send.impl";
import rootDependencies from "../../../../dependencies";

const forward = <Ctx, Args, Returns>(handler: (ctx: Ctx, args: Args) => Promise<Returns>) => (ctx: Ctx, args: Args) => handler(ctx, args);

const definitions = ConvexFunctionDefinitions.buildForGroup<typeof import("../../../../admin/customerNotifications/send.spec")["default"]>(tableNames, groupLayer, { all: rootDependencies });

/**
 * Registration tree consumed by the generated Convex entry point. Implement
 * handlers with `FunctionImpl.make` from `confect/_generated/server`. To invoke
 * a function, pass a leaf from `confect/_generated/refs` to a client or runner
 * rather than importing this tree.
 *
 * @internal
 */
export default {
["enqueueRecipient"]: RegisteredConvexFunction.register({ ...definitions["enqueueRecipient"], handler: forward(definitions["enqueueRecipient"].handler) }),
["sendCancellation"]: RegisteredConvexFunction.register({ ...definitions["sendCancellation"], handler: forward(definitions["sendCancellation"].handler) }),
["sendLostCustomer"]: RegisteredConvexFunction.register({ ...definitions["sendLostCustomer"], handler: forward(definitions["sendLostCustomer"].handler) }),
["sendNewCustomer"]: RegisteredConvexFunction.register({ ...definitions["sendNewCustomer"], handler: forward(definitions["sendNewCustomer"].handler) }),
} as RegisteredFunctions.FromGroupSpec<typeof import("../../../../admin/customerNotifications/send.spec")["default"]>;
