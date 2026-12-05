import { ConvexFunctionDefinitions, RegisteredConvexFunction, type RegisteredFunctions } from "@confect/server";
import databaseSchema from "../schema";
import groupLayer from "../../auth.impl";

const forward = <Ctx, Args, Returns>(handler: (ctx: Ctx, args: Args) => Promise<Returns>) => (ctx: Ctx, args: Args) => handler(ctx, args);

const definitions = ConvexFunctionDefinitions.buildForGroup<typeof import("../../auth.spec")["default"]>(databaseSchema, groupLayer);

export default {
["getAvailableOAuthProviders"]: RegisteredConvexFunction.register({ ...definitions["getAvailableOAuthProviders"], handler: forward(definitions["getAvailableOAuthProviders"].handler) }),
["issuePasswordReset"]: RegisteredConvexFunction.register({ ...definitions["issuePasswordReset"], handler: forward(definitions["issuePasswordReset"].handler) }),
["completePasswordReset"]: RegisteredConvexFunction.register({ ...definitions["completePasswordReset"], handler: forward(definitions["completePasswordReset"].handler) }),
["commitPasswordChange"]: RegisteredConvexFunction.register({ ...definitions["commitPasswordChange"], handler: forward(definitions["commitPasswordChange"].handler) }),
["revokeSessions"]: RegisteredConvexFunction.register({ ...definitions["revokeSessions"], handler: forward(definitions["revokeSessions"].handler) }),
["revokeSessionTokens"]: RegisteredConvexFunction.register({ ...definitions["revokeSessionTokens"], handler: forward(definitions["revokeSessionTokens"].handler) }),
["onCreate"]: definitions["onCreate"].handler,
["onDelete"]: definitions["onDelete"].handler,
["onUpdate"]: definitions["onUpdate"].handler,
} as RegisteredFunctions.RegisteredFunctionsForGroupSpec<typeof import("../../auth.spec")["default"]>;
