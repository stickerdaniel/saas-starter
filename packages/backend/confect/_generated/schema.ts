import { DatabaseSchema as DatabaseSchema_ } from "@confect/server";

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
 * Registry of all application table handles. Import its type when a service or
 * helper needs the full database model.
 *
 * **Gotchas**
 *
 * A value import loads every table module. In handlers, import individual handles
 * from `_generated/tables` instead.
 *
 * @category schemas
 */
const databaseSchema: DatabaseSchema_.DatabaseSchema<{
  readonly accountActivity: typeof accountActivityTable;
  readonly adminAuditLogs: typeof adminAuditLogsTable;
  readonly adminNotificationPreferences: typeof adminNotificationPreferencesTable;
  readonly adminProfiles: typeof adminProfilesTable;
  readonly adminSettings: typeof adminSettingsTable;
  readonly aiChatHistoryMigration: typeof aiChatHistoryMigrationTable;
  readonly aiChatMessageReceipts: typeof aiChatMessageReceiptsTable;
  readonly aiChatOpenReplies: typeof aiChatOpenRepliesTable;
  readonly aiChatThreads: typeof aiChatThreadsTable;
  readonly aiUsage: typeof aiUsageTable;
  readonly customerNotifications: typeof customerNotificationsTable;
  readonly dashboardCounters: typeof dashboardCountersTable;
  readonly emailEvents: typeof emailEventsTable;
  readonly fileMetadata: typeof fileMetadataTable;
  readonly fileOwners: typeof fileOwnersTable;
  readonly founderEmailSends: typeof founderEmailSendsTable;
  readonly founderIncidentDrafts: typeof founderIncidentDraftsTable;
  readonly founderIncidentEmails: typeof founderIncidentEmailsTable;
  readonly founderWelcomeEmails: typeof founderWelcomeEmailsTable;
  readonly historyMoves: typeof historyMovesTable;
  readonly internalUserNotes: typeof internalUserNotesTable;
  readonly journeyCaptureStarts: typeof journeyCaptureStartsTable;
  readonly messages: typeof messagesTable;
  readonly oauthConnectionUses: typeof oauthConnectionUsesTable;
  readonly oauthGrantEpochs: typeof oauthGrantEpochsTable;
  readonly organizationProvisioningMigration: typeof organizationProvisioningMigrationTable;
  readonly passkeyNudgeDismissals: typeof passkeyNudgeDismissalsTable;
  readonly pendingAdminNotifications: typeof pendingAdminNotificationsTable;
  readonly personalEmailSuppressions: typeof personalEmailSuppressionsTable;
  readonly productTours: typeof productToursTable;
  readonly supportAgentPrompts: typeof supportAgentPromptsTable;
  readonly supportMessageContexts: typeof supportMessageContextsTable;
  readonly supportNotificationReceipts: typeof supportNotificationReceiptsTable;
  readonly supportRateLimitAlerts: typeof supportRateLimitAlertsTable;
  readonly supportSearchTextMigration: typeof supportSearchTextMigrationTable;
  readonly supportThreads: typeof supportThreadsTable;
  readonly visitorCleanup: typeof visitorCleanupTable;
  readonly visitorSessionDataMigration: typeof visitorSessionDataMigrationTable;
}> = DatabaseSchema_.make({
  accountActivity: accountActivityTable,
  adminAuditLogs: adminAuditLogsTable,
  adminNotificationPreferences: adminNotificationPreferencesTable,
  adminProfiles: adminProfilesTable,
  adminSettings: adminSettingsTable,
  aiChatHistoryMigration: aiChatHistoryMigrationTable,
  aiChatMessageReceipts: aiChatMessageReceiptsTable,
  aiChatOpenReplies: aiChatOpenRepliesTable,
  aiChatThreads: aiChatThreadsTable,
  aiUsage: aiUsageTable,
  customerNotifications: customerNotificationsTable,
  dashboardCounters: dashboardCountersTable,
  emailEvents: emailEventsTable,
  fileMetadata: fileMetadataTable,
  fileOwners: fileOwnersTable,
  founderEmailSends: founderEmailSendsTable,
  founderIncidentDrafts: founderIncidentDraftsTable,
  founderIncidentEmails: founderIncidentEmailsTable,
  founderWelcomeEmails: founderWelcomeEmailsTable,
  historyMoves: historyMovesTable,
  internalUserNotes: internalUserNotesTable,
  journeyCaptureStarts: journeyCaptureStartsTable,
  messages: messagesTable,
  oauthConnectionUses: oauthConnectionUsesTable,
  oauthGrantEpochs: oauthGrantEpochsTable,
  organizationProvisioningMigration: organizationProvisioningMigrationTable,
  passkeyNudgeDismissals: passkeyNudgeDismissalsTable,
  pendingAdminNotifications: pendingAdminNotificationsTable,
  personalEmailSuppressions: personalEmailSuppressionsTable,
  productTours: productToursTable,
  supportAgentPrompts: supportAgentPromptsTable,
  supportMessageContexts: supportMessageContextsTable,
  supportNotificationReceipts: supportNotificationReceiptsTable,
  supportRateLimitAlerts: supportRateLimitAlertsTable,
  supportSearchTextMigration: supportSearchTextMigrationTable,
  supportThreads: supportThreadsTable,
  visitorCleanup: visitorCleanupTable,
  visitorSessionDataMigration: visitorSessionDataMigrationTable,
});

export default databaseSchema;
