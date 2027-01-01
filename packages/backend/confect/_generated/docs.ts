import type { Document } from "@confect/server";
import type schemaDefinition from "./schema";

/**
 * Decoded document from `accountActivity`, including the system fields `_id` and
 * `_creationTime`.
 *
 * @category models
 */
export type AccountActivityDoc = Document.Document<typeof schemaDefinition, "accountActivity">;
/**
 * Decoded document from `adminAuditLogs`, including the system fields `_id` and
 * `_creationTime`.
 *
 * @category models
 */
export type AdminAuditLogsDoc = Document.Document<typeof schemaDefinition, "adminAuditLogs">;
/**
 * Decoded document from `adminNotificationPreferences`, including the system fields `_id` and
 * `_creationTime`.
 *
 * @category models
 */
export type AdminNotificationPreferencesDoc = Document.Document<typeof schemaDefinition, "adminNotificationPreferences">;
/**
 * Decoded document from `adminProfiles`, including the system fields `_id` and
 * `_creationTime`.
 *
 * @category models
 */
export type AdminProfilesDoc = Document.Document<typeof schemaDefinition, "adminProfiles">;
/**
 * Decoded document from `adminSettings`, including the system fields `_id` and
 * `_creationTime`.
 *
 * @category models
 */
export type AdminSettingsDoc = Document.Document<typeof schemaDefinition, "adminSettings">;
/**
 * Decoded document from `aiChatHistoryMigration`, including the system fields `_id` and
 * `_creationTime`.
 *
 * @category models
 */
export type AiChatHistoryMigrationDoc = Document.Document<typeof schemaDefinition, "aiChatHistoryMigration">;
/**
 * Decoded document from `aiChatMessageReceipts`, including the system fields `_id` and
 * `_creationTime`.
 *
 * @category models
 */
export type AiChatMessageReceiptsDoc = Document.Document<typeof schemaDefinition, "aiChatMessageReceipts">;
/**
 * Decoded document from `aiChatOpenReplies`, including the system fields `_id` and
 * `_creationTime`.
 *
 * @category models
 */
export type AiChatOpenRepliesDoc = Document.Document<typeof schemaDefinition, "aiChatOpenReplies">;
/**
 * Decoded document from `aiChatThreads`, including the system fields `_id` and
 * `_creationTime`.
 *
 * @category models
 */
export type AiChatThreadsDoc = Document.Document<typeof schemaDefinition, "aiChatThreads">;
/**
 * Decoded document from `aiUsage`, including the system fields `_id` and
 * `_creationTime`.
 *
 * @category models
 */
export type AiUsageDoc = Document.Document<typeof schemaDefinition, "aiUsage">;
/**
 * Decoded document from `customerNotifications`, including the system fields `_id` and
 * `_creationTime`.
 *
 * @category models
 */
export type CustomerNotificationsDoc = Document.Document<typeof schemaDefinition, "customerNotifications">;
/**
 * Decoded document from `dashboardCounters`, including the system fields `_id` and
 * `_creationTime`.
 *
 * @category models
 */
export type DashboardCountersDoc = Document.Document<typeof schemaDefinition, "dashboardCounters">;
/**
 * Decoded document from `emailEvents`, including the system fields `_id` and
 * `_creationTime`.
 *
 * @category models
 */
export type EmailEventsDoc = Document.Document<typeof schemaDefinition, "emailEvents">;
/**
 * Decoded document from `fileMetadata`, including the system fields `_id` and
 * `_creationTime`.
 *
 * @category models
 */
export type FileMetadataDoc = Document.Document<typeof schemaDefinition, "fileMetadata">;
/**
 * Decoded document from `fileOwners`, including the system fields `_id` and
 * `_creationTime`.
 *
 * @category models
 */
export type FileOwnersDoc = Document.Document<typeof schemaDefinition, "fileOwners">;
/**
 * Decoded document from `founderEmailSends`, including the system fields `_id` and
 * `_creationTime`.
 *
 * @category models
 */
export type FounderEmailSendsDoc = Document.Document<typeof schemaDefinition, "founderEmailSends">;
/**
 * Decoded document from `founderIncidentDrafts`, including the system fields `_id` and
 * `_creationTime`.
 *
 * @category models
 */
export type FounderIncidentDraftsDoc = Document.Document<typeof schemaDefinition, "founderIncidentDrafts">;
/**
 * Decoded document from `founderIncidentEmails`, including the system fields `_id` and
 * `_creationTime`.
 *
 * @category models
 */
export type FounderIncidentEmailsDoc = Document.Document<typeof schemaDefinition, "founderIncidentEmails">;
/**
 * Decoded document from `founderWelcomeEmails`, including the system fields `_id` and
 * `_creationTime`.
 *
 * @category models
 */
export type FounderWelcomeEmailsDoc = Document.Document<typeof schemaDefinition, "founderWelcomeEmails">;
/**
 * Decoded document from `historyMoves`, including the system fields `_id` and
 * `_creationTime`.
 *
 * @category models
 */
export type HistoryMovesDoc = Document.Document<typeof schemaDefinition, "historyMoves">;
/**
 * Decoded document from `internalUserNotes`, including the system fields `_id` and
 * `_creationTime`.
 *
 * @category models
 */
export type InternalUserNotesDoc = Document.Document<typeof schemaDefinition, "internalUserNotes">;
/**
 * Decoded document from `journeyCaptureStarts`, including the system fields `_id` and
 * `_creationTime`.
 *
 * @category models
 */
export type JourneyCaptureStartsDoc = Document.Document<typeof schemaDefinition, "journeyCaptureStarts">;
/**
 * Decoded document from `messages`, including the system fields `_id` and
 * `_creationTime`.
 *
 * @category models
 */
export type MessagesDoc = Document.Document<typeof schemaDefinition, "messages">;
/**
 * Decoded document from `oauthConnectionUses`, including the system fields `_id` and
 * `_creationTime`.
 *
 * @category models
 */
export type OauthConnectionUsesDoc = Document.Document<typeof schemaDefinition, "oauthConnectionUses">;
/**
 * Decoded document from `oauthGrantEpochs`, including the system fields `_id` and
 * `_creationTime`.
 *
 * @category models
 */
export type OauthGrantEpochsDoc = Document.Document<typeof schemaDefinition, "oauthGrantEpochs">;
/**
 * Decoded document from `organizationProvisioningMigration`, including the system fields `_id` and
 * `_creationTime`.
 *
 * @category models
 */
export type OrganizationProvisioningMigrationDoc = Document.Document<typeof schemaDefinition, "organizationProvisioningMigration">;
/**
 * Decoded document from `passkeyNudgeDismissals`, including the system fields `_id` and
 * `_creationTime`.
 *
 * @category models
 */
export type PasskeyNudgeDismissalsDoc = Document.Document<typeof schemaDefinition, "passkeyNudgeDismissals">;
/**
 * Decoded document from `pendingAdminNotifications`, including the system fields `_id` and
 * `_creationTime`.
 *
 * @category models
 */
export type PendingAdminNotificationsDoc = Document.Document<typeof schemaDefinition, "pendingAdminNotifications">;
/**
 * Decoded document from `personalEmailSuppressions`, including the system fields `_id` and
 * `_creationTime`.
 *
 * @category models
 */
export type PersonalEmailSuppressionsDoc = Document.Document<typeof schemaDefinition, "personalEmailSuppressions">;
/**
 * Decoded document from `productTours`, including the system fields `_id` and
 * `_creationTime`.
 *
 * @category models
 */
export type ProductToursDoc = Document.Document<typeof schemaDefinition, "productTours">;
/**
 * Decoded document from `supportAgentPrompts`, including the system fields `_id` and
 * `_creationTime`.
 *
 * @category models
 */
export type SupportAgentPromptsDoc = Document.Document<typeof schemaDefinition, "supportAgentPrompts">;
/**
 * Decoded document from `supportMessageContexts`, including the system fields `_id` and
 * `_creationTime`.
 *
 * @category models
 */
export type SupportMessageContextsDoc = Document.Document<typeof schemaDefinition, "supportMessageContexts">;
/**
 * Decoded document from `supportNotificationReceipts`, including the system fields `_id` and
 * `_creationTime`.
 *
 * @category models
 */
export type SupportNotificationReceiptsDoc = Document.Document<typeof schemaDefinition, "supportNotificationReceipts">;
/**
 * Decoded document from `supportRateLimitAlerts`, including the system fields `_id` and
 * `_creationTime`.
 *
 * @category models
 */
export type SupportRateLimitAlertsDoc = Document.Document<typeof schemaDefinition, "supportRateLimitAlerts">;
/**
 * Decoded document from `supportSearchTextMigration`, including the system fields `_id` and
 * `_creationTime`.
 *
 * @category models
 */
export type SupportSearchTextMigrationDoc = Document.Document<typeof schemaDefinition, "supportSearchTextMigration">;
/**
 * Decoded document from `supportThreads`, including the system fields `_id` and
 * `_creationTime`.
 *
 * @category models
 */
export type SupportThreadsDoc = Document.Document<typeof schemaDefinition, "supportThreads">;
/**
 * Decoded document from `visitorCleanup`, including the system fields `_id` and
 * `_creationTime`.
 *
 * @category models
 */
export type VisitorCleanupDoc = Document.Document<typeof schemaDefinition, "visitorCleanup">;
/**
 * Decoded document from `visitorSessionDataMigration`, including the system fields `_id` and
 * `_creationTime`.
 *
 * @category models
 */
export type VisitorSessionDataMigrationDoc = Document.Document<typeof schemaDefinition, "visitorSessionDataMigration">;

/**
 * Map from application table names to the decoded document types returned by the
 * database services. System tables are not included.
 *
 * @category models
 */
export interface Docs {
  accountActivity: AccountActivityDoc;
  adminAuditLogs: AdminAuditLogsDoc;
  adminNotificationPreferences: AdminNotificationPreferencesDoc;
  adminProfiles: AdminProfilesDoc;
  adminSettings: AdminSettingsDoc;
  aiChatHistoryMigration: AiChatHistoryMigrationDoc;
  aiChatMessageReceipts: AiChatMessageReceiptsDoc;
  aiChatOpenReplies: AiChatOpenRepliesDoc;
  aiChatThreads: AiChatThreadsDoc;
  aiUsage: AiUsageDoc;
  customerNotifications: CustomerNotificationsDoc;
  dashboardCounters: DashboardCountersDoc;
  emailEvents: EmailEventsDoc;
  fileMetadata: FileMetadataDoc;
  fileOwners: FileOwnersDoc;
  founderEmailSends: FounderEmailSendsDoc;
  founderIncidentDrafts: FounderIncidentDraftsDoc;
  founderIncidentEmails: FounderIncidentEmailsDoc;
  founderWelcomeEmails: FounderWelcomeEmailsDoc;
  historyMoves: HistoryMovesDoc;
  internalUserNotes: InternalUserNotesDoc;
  journeyCaptureStarts: JourneyCaptureStartsDoc;
  messages: MessagesDoc;
  oauthConnectionUses: OauthConnectionUsesDoc;
  oauthGrantEpochs: OauthGrantEpochsDoc;
  organizationProvisioningMigration: OrganizationProvisioningMigrationDoc;
  passkeyNudgeDismissals: PasskeyNudgeDismissalsDoc;
  pendingAdminNotifications: PendingAdminNotificationsDoc;
  personalEmailSuppressions: PersonalEmailSuppressionsDoc;
  productTours: ProductToursDoc;
  supportAgentPrompts: SupportAgentPromptsDoc;
  supportMessageContexts: SupportMessageContextsDoc;
  supportNotificationReceipts: SupportNotificationReceiptsDoc;
  supportRateLimitAlerts: SupportRateLimitAlertsDoc;
  supportSearchTextMigration: SupportSearchTextMigrationDoc;
  supportThreads: SupportThreadsDoc;
  visitorCleanup: VisitorCleanupDoc;
  visitorSessionDataMigration: VisitorSessionDataMigrationDoc;
}
