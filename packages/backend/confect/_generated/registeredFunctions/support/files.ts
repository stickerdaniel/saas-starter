import { ConvexFunctionDefinitions, RegisteredConvexFunction, type RegisteredFunctions } from "@confect/server";
import databaseSchema from "../../schema";
import groupLayer from "../../../support/files.impl";

const forward = <Ctx, Args, Returns>(handler: (ctx: Ctx, args: Args) => Promise<Returns>) => (ctx: Ctx, args: Args) => handler(ctx, args);

const definitions = ConvexFunctionDefinitions.buildForGroup<typeof import("../../../support/files.spec")["default"]>(databaseSchema, groupLayer);

export default {
["authorizeUpload"]: RegisteredConvexFunction.register({ ...definitions["authorizeUpload"], handler: forward(definitions["authorizeUpload"].handler) }),
["checkPreviewAccess"]: RegisteredConvexFunction.register({ ...definitions["checkPreviewAccess"], handler: forward(definitions["checkPreviewAccess"].handler) }),
["getAttachmentText"]: RegisteredConvexFunction.register({ ...definitions["getAttachmentText"], handler: forward(definitions["getAttachmentText"].handler) }),
} as RegisteredFunctions.RegisteredFunctionsForGroupSpec<typeof import("../../../support/files.spec")["default"]>;
