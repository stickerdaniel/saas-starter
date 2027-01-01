import { ConvexFunctionDefinitions, RegisteredConvexFunction, type RegisteredFunctions } from "@confect/server";
import tableNames from "../tableNames";
import groupLayer from "../../tests.impl";
import rootDependencies from "../../dependencies";

const forward = <Ctx, Args, Returns>(handler: (ctx: Ctx, args: Args) => Promise<Returns>) => (ctx: Ctx, args: Args) => handler(ctx, args);

const definitions = ConvexFunctionDefinitions.buildForGroup<typeof import("../../tests.spec")["default"]>(tableNames, groupLayer, { all: rootDependencies });

/**
 * Registration tree consumed by the generated Convex entry point. Implement
 * handlers with `FunctionImpl.make` from `confect/_generated/server`. To invoke
 * a function, pass a leaf from `confect/_generated/refs` to a client or runner
 * rather than importing this tree.
 *
 * @internal
 */
export default {
["cleanupAnonymousSupportThreads"]: RegisteredConvexFunction.register({ ...definitions["cleanupAnonymousSupportThreads"], handler: forward(definitions["cleanupAnonymousSupportThreads"].handler) }),
["deleteAgentThread"]: RegisteredConvexFunction.register({ ...definitions["deleteAgentThread"], handler: forward(definitions["deleteAgentThread"].handler) }),
["cleanupTestData"]: RegisteredConvexFunction.register({ ...definitions["cleanupTestData"], handler: forward(definitions["cleanupTestData"].handler) }),
["createAnonymousSupportThread"]: RegisteredConvexFunction.register({ ...definitions["createAnonymousSupportThread"], handler: forward(definitions["createAnonymousSupportThread"].handler) }),
["createTestAdminUser"]: RegisteredConvexFunction.register({ ...definitions["createTestAdminUser"], handler: forward(definitions["createTestAdminUser"].handler) }),
["createUnreadAnonymousSupportReply"]: RegisteredConvexFunction.register({ ...definitions["createUnreadAnonymousSupportReply"], handler: forward(definitions["createUnreadAnonymousSupportReply"].handler) }),
["deleteAiChatHistoryRows"]: RegisteredConvexFunction.register({ ...definitions["deleteAiChatHistoryRows"], handler: forward(definitions["deleteAiChatHistoryRows"].handler) }),
["deleteAuditLogRows"]: RegisteredConvexFunction.register({ ...definitions["deleteAuditLogRows"], handler: forward(definitions["deleteAuditLogRows"].handler) }),
["deleteOwnedFixture"]: RegisteredConvexFunction.register({ ...definitions["deleteOwnedFixture"], handler: forward(definitions["deleteOwnedFixture"].handler) }),
["deleteSupportNotificationFixture"]: RegisteredConvexFunction.register({ ...definitions["deleteSupportNotificationFixture"], handler: forward(definitions["deleteSupportNotificationFixture"].handler) }),
["deleteTestUser"]: RegisteredConvexFunction.register({ ...definitions["deleteTestUser"], handler: forward(definitions["deleteTestUser"].handler) }),
["findOwnedTestData"]: RegisteredConvexFunction.register({ ...definitions["findOwnedTestData"], handler: forward(definitions["findOwnedTestData"].handler) }),
["getAuthUserIdByEmail"]: RegisteredConvexFunction.register({ ...definitions["getAuthUserIdByEmail"], handler: forward(definitions["getAuthUserIdByEmail"].handler) }),
["getPasswordResetToken"]: RegisteredConvexFunction.register({ ...definitions["getPasswordResetToken"], handler: forward(definitions["getPasswordResetToken"].handler) }),
["getSupportThreadsByUserId"]: RegisteredConvexFunction.register({ ...definitions["getSupportThreadsByUserId"], handler: forward(definitions["getSupportThreadsByUserId"].handler) }),
["health"]: RegisteredConvexFunction.register({ ...definitions["health"], handler: forward(definitions["health"].handler) }),
["recoverSupportNotificationFixture"]: RegisteredConvexFunction.register({ ...definitions["recoverSupportNotificationFixture"], handler: forward(definitions["recoverSupportNotificationFixture"].handler) }),
["resetAiChatFileUploadLimit"]: RegisteredConvexFunction.register({ ...definitions["resetAiChatFileUploadLimit"], handler: forward(definitions["resetAiChatFileUploadLimit"].handler) }),
["resetOAuthRegistrationLimit"]: RegisteredConvexFunction.register({ ...definitions["resetOAuthRegistrationLimit"], handler: forward(definitions["resetOAuthRegistrationLimit"].handler) }),
["seedAiChatHistoryRows"]: RegisteredConvexFunction.register({ ...definitions["seedAiChatHistoryRows"], handler: forward(definitions["seedAiChatHistoryRows"].handler) }),
["seedAuditLogRows"]: RegisteredConvexFunction.register({ ...definitions["seedAuditLogRows"], handler: forward(definitions["seedAuditLogRows"].handler) }),
["seedSupportNotificationClaim"]: RegisteredConvexFunction.register({ ...definitions["seedSupportNotificationClaim"], handler: forward(definitions["seedSupportNotificationClaim"].handler) }),
["startScriptedReply"]: RegisteredConvexFunction.register({ ...definitions["startScriptedReply"], handler: forward(definitions["startScriptedReply"].handler) }),
["streamScriptedReply"]: RegisteredConvexFunction.register({ ...definitions["streamScriptedReply"], handler: forward(definitions["streamScriptedReply"].handler) }),
["verifyTestUserEmail"]: RegisteredConvexFunction.register({ ...definitions["verifyTestUserEmail"], handler: forward(definitions["verifyTestUserEmail"].handler) }),
} as RegisteredFunctions.FromGroupSpec<typeof import("../../tests.spec")["default"]>;
