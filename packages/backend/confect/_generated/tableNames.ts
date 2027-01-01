/**
 * Names of the application's declared tables, excluding Convex system tables. Use
 * this list in test setup to supply table names without importing their schemas.
 *
 * @category constants
 */
export default ["accountActivity", "adminAuditLogs", "adminNotificationPreferences", "adminProfiles", "adminSettings", "aiChatHistoryMigration", "aiChatMessageReceipts", "aiChatOpenReplies", "aiChatThreads", "aiUsage", "customerNotifications", "dashboardCounters", "emailEvents", "fileMetadata", "fileOwners", "founderEmailSends", "founderIncidentDrafts", "founderIncidentEmails", "founderWelcomeEmails", "historyMoves", "internalUserNotes", "journeyCaptureStarts", "messages", "oauthConnectionUses", "oauthGrantEpochs", "organizationProvisioningMigration", "passkeyNudgeDismissals", "pendingAdminNotifications", "personalEmailSuppressions", "productTours", "supportAgentPrompts", "supportMessageContexts", "supportNotificationReceipts", "supportRateLimitAlerts", "supportSearchTextMigration", "supportThreads", "visitorCleanup", "visitorSessionDataMigration"] as const;
