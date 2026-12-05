import { ConvexFunctionDefinitions, RegisteredConvexFunction, type RegisteredFunctions } from "@confect/server";
import databaseSchema from "../../schema";
import groupLayer from "../../../visitors/cleanup.impl";

const forward = <Ctx, Args, Returns>(handler: (ctx: Ctx, args: Args) => Promise<Returns>) => (ctx: Ctx, args: Args) => handler(ctx, args);

const definitions = ConvexFunctionDefinitions.buildForGroup<typeof import("../../../visitors/cleanup.spec")["default"]>(databaseSchema, groupLayer);

export default {
["deleteStaleVisitors"]: RegisteredConvexFunction.register({ ...definitions["deleteStaleVisitors"], handler: forward(definitions["deleteStaleVisitors"].handler) }),
} as RegisteredFunctions.RegisteredFunctionsForGroupSpec<typeof import("../../../visitors/cleanup.spec")["default"]>;
