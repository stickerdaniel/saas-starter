import { ConvexFunctionDefinitions, RegisteredConvexFunction, type RegisteredFunctions } from "@confect/server";
import databaseSchema from "../../schema";
import groupLayer from "../../../account/closure.impl";

const forward = <Ctx, Args, Returns>(handler: (ctx: Ctx, args: Args) => Promise<Returns>) => (ctx: Ctx, args: Args) => handler(ctx, args);

const definitions = ConvexFunctionDefinitions.buildForGroup<typeof import("../../../account/closure.spec")["default"]>(databaseSchema, groupLayer);

export default {
["admit"]: RegisteredConvexFunction.register({ ...definitions["admit"], handler: forward(definitions["admit"].handler) }),
["closeAccount"]: RegisteredConvexFunction.register({ ...definitions["closeAccount"], handler: forward(definitions["closeAccount"].handler) }),
["commit"]: RegisteredConvexFunction.register({ ...definitions["commit"], handler: forward(definitions["commit"].handler) }),
["continueCleanup"]: RegisteredConvexFunction.register({ ...definitions["continueCleanup"], handler: forward(definitions["continueCleanup"].handler) }),
} as RegisteredFunctions.RegisteredFunctionsForGroupSpec<typeof import("../../../account/closure.spec")["default"]>;
