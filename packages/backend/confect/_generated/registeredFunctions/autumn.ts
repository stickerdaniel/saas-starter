import { ConvexFunctionDefinitions, RegisteredConvexFunction, type RegisteredFunctions } from "@confect/server";
import databaseSchema from "../schema";
import groupLayer from "../../autumn.impl";

const forward = <Ctx, Args, Returns>(handler: (ctx: Ctx, args: Args) => Promise<Returns>) => (ctx: Ctx, args: Args) => handler(ctx, args);

const definitions = ConvexFunctionDefinitions.buildForGroup<typeof import("../../autumn.spec")["default"]>(databaseSchema, groupLayer);

export default {
["attach"]: RegisteredConvexFunction.register({ ...definitions["attach"], handler: forward(definitions["attach"].handler) }),
["billingPortal"]: RegisteredConvexFunction.register({ ...definitions["billingPortal"], handler: forward(definitions["billingPortal"].handler) }),
["checkout"]: RegisteredConvexFunction.register({ ...definitions["checkout"], handler: forward(definitions["checkout"].handler) }),
["createCustomer"]: definitions["createCustomer"].handler,
} as RegisteredFunctions.RegisteredFunctionsForGroupSpec<typeof import("../../autumn.spec")["default"]>;
