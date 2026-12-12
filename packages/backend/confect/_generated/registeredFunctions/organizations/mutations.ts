import { ConvexFunctionDefinitions, RegisteredConvexFunction, type RegisteredFunctions } from "@confect/server";
import databaseSchema from "../../schema";
import groupLayer from "../../../organizations/mutations.impl";

const forward = <Ctx, Args, Returns>(handler: (ctx: Ctx, args: Args) => Promise<Returns>) => (ctx: Ctx, args: Args) => handler(ctx, args);

const definitions = ConvexFunctionDefinitions.buildForGroup<typeof import("../../../organizations/mutations.spec")["default"]>(databaseSchema, groupLayer);

export default {
["acceptInvitation"]: RegisteredConvexFunction.register({ ...definitions["acceptInvitation"], handler: forward(definitions["acceptInvitation"].handler) }),
["cancelInvitation"]: RegisteredConvexFunction.register({ ...definitions["cancelInvitation"], handler: forward(definitions["cancelInvitation"].handler) }),
["create"]: RegisteredConvexFunction.register({ ...definitions["create"], handler: forward(definitions["create"].handler) }),
["invite"]: RegisteredConvexFunction.register({ ...definitions["invite"], handler: forward(definitions["invite"].handler) }),
["leave"]: RegisteredConvexFunction.register({ ...definitions["leave"], handler: forward(definitions["leave"].handler) }),
["rejectInvitation"]: RegisteredConvexFunction.register({ ...definitions["rejectInvitation"], handler: forward(definitions["rejectInvitation"].handler) }),
["remove"]: RegisteredConvexFunction.register({ ...definitions["remove"], handler: forward(definitions["remove"].handler) }),
["removeMember"]: RegisteredConvexFunction.register({ ...definitions["removeMember"], handler: forward(definitions["removeMember"].handler) }),
["setActive"]: RegisteredConvexFunction.register({ ...definitions["setActive"], handler: forward(definitions["setActive"].handler) }),
["update"]: RegisteredConvexFunction.register({ ...definitions["update"], handler: forward(definitions["update"].handler) }),
["updateMemberRole"]: RegisteredConvexFunction.register({ ...definitions["updateMemberRole"], handler: forward(definitions["updateMemberRole"].handler) }),
} as RegisteredFunctions.RegisteredFunctionsForGroupSpec<typeof import("../../../organizations/mutations.spec")["default"]>;
