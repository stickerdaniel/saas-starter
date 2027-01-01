import { defineSchema as defineSchema_ } from "convex/server";
import { Table as Table_ } from "@confect/server";

import accountActivityTable from "./tables/accountActivity";
import adminAuditLogsTable from "./tables/adminAuditLogs";
import adminNotificationPreferencesTable from "./tables/adminNotificationPreferences";
import adminProfilesTable from "./tables/adminProfiles";
import adminSettingsTable from "./tables/adminSettings";
import aiChatHistoryMigrationTable from "./tables/aiChatHistoryMigration";
import aiChatMessageReceiptsTable from "./tables/aiChatMessageReceipts";
import aiChatOpenRepliesTable from "./tables/aiChatOpenReplies";
import aiChatThreadsTable from "./tables/aiChatThreads";
import aiUsageTable from "./tables/aiUsage";
import customerNotificationsTable from "./tables/customerNotifications";
import dashboardCountersTable from "./tables/dashboardCounters";
import emailEventsTable from "./tables/emailEvents";
import fileMetadataTable from "./tables/fileMetadata";
import fileOwnersTable from "./tables/fileOwners";
import founderEmailSendsTable from "./tables/founderEmailSends";
import founderIncidentDraftsTable from "./tables/founderIncidentDrafts";
import founderIncidentEmailsTable from "./tables/founderIncidentEmails";
import founderWelcomeEmailsTable from "./tables/founderWelcomeEmails";
import historyMovesTable from "./tables/historyMoves";
import internalUserNotesTable from "./tables/internalUserNotes";
import journeyCaptureStartsTable from "./tables/journeyCaptureStarts";
import messagesTable from "./tables/messages";
import oauthConnectionUsesTable from "./tables/oauthConnectionUses";
import oauthGrantEpochsTable from "./tables/oauthGrantEpochs";
import organizationProvisioningMigrationTable from "./tables/organizationProvisioningMigration";
import passkeyNudgeDismissalsTable from "./tables/passkeyNudgeDismissals";
import pendingAdminNotificationsTable from "./tables/pendingAdminNotifications";
import personalEmailSuppressionsTable from "./tables/personalEmailSuppressions";
import productToursTable from "./tables/productTours";
import supportAgentPromptsTable from "./tables/supportAgentPrompts";
import supportMessageContextsTable from "./tables/supportMessageContexts";
import supportNotificationReceiptsTable from "./tables/supportNotificationReceipts";
import supportRateLimitAlertsTable from "./tables/supportRateLimitAlerts";
import supportSearchTextMigrationTable from "./tables/supportSearchTextMigration";
import supportThreadsTable from "./tables/supportThreads";
import visitorCleanupTable from "./tables/visitorCleanup";
import visitorSessionDataMigrationTable from "./tables/visitorSessionDataMigration";

/**
 * Convex schema containing the validators and indexes for every application table.
 * Use it for deployment or pass it to the test backend.
 *
 * **Gotchas**
 *
 * Importing this module constructs every table's deployment definition. Import
 * individual handles from `_generated/tables` in function implementations.
 *
 * @category schemas
 */
export default defineSchema_({
  accountActivity: Table_.tableDefinition(accountActivityTable),
  adminAuditLogs: Table_.tableDefinition(adminAuditLogsTable),
  adminNotificationPreferences: Table_.tableDefinition(adminNotificationPreferencesTable),
  adminProfiles: Table_.tableDefinition(adminProfilesTable),
  adminSettings: Table_.tableDefinition(adminSettingsTable),
  aiChatHistoryMigration: Table_.tableDefinition(aiChatHistoryMigrationTable),
  aiChatMessageReceipts: Table_.tableDefinition(aiChatMessageReceiptsTable),
  aiChatOpenReplies: Table_.tableDefinition(aiChatOpenRepliesTable),
  aiChatThreads: Table_.tableDefinition(aiChatThreadsTable),
  aiUsage: Table_.tableDefinition(aiUsageTable),
  customerNotifications: Table_.tableDefinition(customerNotificationsTable),
  dashboardCounters: Table_.tableDefinition(dashboardCountersTable),
  emailEvents: Table_.tableDefinition(emailEventsTable),
  fileMetadata: Table_.tableDefinition(fileMetadataTable),
  fileOwners: Table_.tableDefinition(fileOwnersTable),
  founderEmailSends: Table_.tableDefinition(founderEmailSendsTable),
  founderIncidentDrafts: Table_.tableDefinition(founderIncidentDraftsTable),
  founderIncidentEmails: Table_.tableDefinition(founderIncidentEmailsTable),
  founderWelcomeEmails: Table_.tableDefinition(founderWelcomeEmailsTable),
  historyMoves: Table_.tableDefinition(historyMovesTable),
  internalUserNotes: Table_.tableDefinition(internalUserNotesTable),
  journeyCaptureStarts: Table_.tableDefinition(journeyCaptureStartsTable),
  messages: Table_.tableDefinition(messagesTable),
  oauthConnectionUses: Table_.tableDefinition(oauthConnectionUsesTable),
  oauthGrantEpochs: Table_.tableDefinition(oauthGrantEpochsTable),
  organizationProvisioningMigration: Table_.tableDefinition(organizationProvisioningMigrationTable),
  passkeyNudgeDismissals: Table_.tableDefinition(passkeyNudgeDismissalsTable),
  pendingAdminNotifications: Table_.tableDefinition(pendingAdminNotificationsTable),
  personalEmailSuppressions: Table_.tableDefinition(personalEmailSuppressionsTable),
  productTours: Table_.tableDefinition(productToursTable),
  supportAgentPrompts: Table_.tableDefinition(supportAgentPromptsTable),
  supportMessageContexts: Table_.tableDefinition(supportMessageContextsTable),
  supportNotificationReceipts: Table_.tableDefinition(supportNotificationReceiptsTable),
  supportRateLimitAlerts: Table_.tableDefinition(supportRateLimitAlertsTable),
  supportSearchTextMigration: Table_.tableDefinition(supportSearchTextMigrationTable),
  supportThreads: Table_.tableDefinition(supportThreadsTable),
  visitorCleanup: Table_.tableDefinition(visitorCleanupTable),
  visitorSessionDataMigration: Table_.tableDefinition(visitorSessionDataMigrationTable),
});
