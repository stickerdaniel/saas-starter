import { GenericId } from "@confect/core";
import type { SystemTableNames } from "convex/server";

export type TableNames = "accountActivity" | "adminAuditLogs" | "adminNotificationPreferences" | "adminProfiles" | "adminSettings" | "aiChatHistoryMigration" | "aiChatMessageReceipts" | "aiChatThreads" | "aiUsage" | "customerNotifications" | "dashboardCounters" | "emailEvents" | "fileMetadata" | "fileOwners" | "founderEmailSends" | "founderIncidentDrafts" | "founderIncidentEmails" | "founderWelcomeEmails" | "historyMoves" | "internalUserNotes" | "journeyCaptureStarts" | "messages" | "oauthConnectionUses" | "oauthGrantEpochs" | "organizationProvisioningMigration" | "passkeyNudgeDismissals" | "pendingAdminNotifications" | "personalEmailSuppressions" | "productTours" | "supportAgentPrompts" | "supportMessageContexts" | "supportNotificationReceipts" | "supportRateLimitAlerts" | "supportThreads" | "visitorCleanup";

export type Id<TableName extends TableNames | SystemTableNames> = GenericId.GenericId<TableName>;

export const Id = <const TableName extends TableNames | SystemTableNames>(
  tableName: TableName,
) => GenericId.GenericId(tableName);
