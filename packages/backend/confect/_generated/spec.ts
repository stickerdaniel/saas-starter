import { GroupSpec as GroupSpec_, Spec } from "@confect/core";
import account_closureSpec from "../account/closure.spec";
import account_devicesSpec from "../account/devices.spec";
import admin_auditLog_queriesSpec from "../admin/auditLog/queries.spec";
import admin_customerNotifications_admissionSpec from "../admin/customerNotifications/admission.spec";
import admin_customerNotifications_cancelSpec from "../admin/customerNotifications/cancel.spec";
import admin_customerNotifications_observeSpec from "../admin/customerNotifications/observe.spec";
import admin_customerNotifications_sendSpec from "../admin/customerNotifications/send.spec";
import admin_founderWelcome_mutationsSpec from "../admin/founderWelcome/mutations.spec";
import admin_founderWelcome_queriesSpec from "../admin/founderWelcome/queries.spec";
import admin_journey_erasureSpec from "../admin/journey/erasure.spec";
import admin_journey_sources_aiChatSpec from "../admin/journey/sources/aiChat.spec";
import admin_journey_sources_communitySpec from "../admin/journey/sources/community.spec";
import admin_journey_sources_supportSpec from "../admin/journey/sources/support.spec";
import admin_mutationsSpec from "../admin/mutations.spec";
import admin_notificationPreferences_indexSpec from "../admin/notificationPreferences/index.spec";
import admin_notificationPreferences_mutationsSpec from "../admin/notificationPreferences/mutations.spec";
import admin_notificationPreferences_queriesSpec from "../admin/notificationPreferences/queries.spec";
import admin_queriesSpec from "../admin/queries.spec";
import admin_support_mutationsSpec from "../admin/support/mutations.spec";
import admin_support_notificationDeliverySpec from "../admin/support/notificationDelivery.spec";
import admin_support_notificationsSpec from "../admin/support/notifications.spec";
import admin_support_queriesSpec from "../admin/support/queries.spec";
import aiChat_activityMigrationSpec from "../aiChat/activityMigration.spec";
import aiChat_filesSpec from "../aiChat/files.spec";
import aiChat_messagesSpec from "../aiChat/messages.spec";
import aiChat_repliesSpec from "../aiChat/replies.spec";
import aiChat_threadsSpec from "../aiChat/threads.spec";
import aiChat_titlesSpec from "../aiChat/titles.spec";
import aiUsage_recordSpec from "../aiUsage/record.spec";
import authSpec from "../auth.spec";
import autumnSpec from "../autumn.spec";
import capabilitiesSpec from "../capabilities.spec";
import emails_eventsSpec from "../emails/events.spec";
import emails_founderEmailBillingSpec from "../emails/founderEmailBilling.spec";
import emails_founderEmailErasureSpec from "../emails/founderEmailErasure.spec";
import emails_founderEmailLedgerSpec from "../emails/founderEmailLedger.spec";
import emails_founderEmailsSpec from "../emails/founderEmails.spec";
import emails_founderIncidentDeliverySpec from "../emails/founderIncidentDelivery.spec";
import emails_founderIncidentDraftsSpec from "../emails/founderIncidentDrafts.spec";
import emails_founderIncidentSendSpec from "../emails/founderIncidentSend.spec";
import emails_sendSpec from "../emails/send.spec";
import files_cleanupSpec from "../files/cleanup.spec";
import files_metadataSpec from "../files/metadata.spec";
import files_ownersSpec from "../files/owners.spec";
import files_vacuumSpec from "../files/vacuum.spec";
import localDevSpec from "../localDev.spec";
import messagesSpec from "../messages.spec";
import oauth_accessSpec from "../oauth/access.spec";
import oauth_cleanupSpec from "../oauth/cleanup.spec";
import oauth_connectionsSpec from "../oauth/connections.spec";
import oauth_metadataSpec from "../oauth/metadata.spec";
import organizations_mutationsSpec from "../organizations/mutations.spec";
import organizations_provisioningMigrationSpec from "../organizations/provisioningMigration.spec";
import organizations_queriesSpec from "../organizations/queries.spec";
import passwordSpec from "../password.spec";
import previewDevSpec from "../previewDev.spec";
import storageSpec from "../storage.spec";
import support_filesSpec from "../support/files.spec";
import support_handoffSpec from "../support/handoff.spec";
import support_messagesSpec from "../support/messages.spec";
import support_migrationSpec from "../support/migration.spec";
import support_promptStoreSpec from "../support/promptStore.spec";
import support_rateLimitAlertsSpec from "../support/rateLimitAlerts.spec";
import support_readStateSpec from "../support/readState.spec";
import support_searchTextMigrationSpec from "../support/searchTextMigration.spec";
import support_threadsSpec from "../support/threads.spec";
import testsSpec from "../tests.spec";
import toursSpec from "../tours.spec";
import usersSpec from "../users.spec";
import visitors_cleanupSpec from "../visitors/cleanup.spec";
import visitors_sessionDataMigrationSpec from "../visitors/sessionDataMigration.spec";

/**
 * Function contract for the application, assembled from its group specs. Use it
 * to inspect the complete function tree without loading handler implementations
 * or evaluating the functions' schema factories.
 *
 * @category models
 */
const spec: Spec.Spec<{
  readonly account: GroupSpec_.NamedAt<GroupSpec_.GroupSpec<"Convex", "account", never, GroupSpec_.NamedAt<typeof account_closureSpec, "closure"> | GroupSpec_.NamedAt<typeof account_devicesSpec, "devices">>, "account">;
  readonly admin: GroupSpec_.NamedAt<GroupSpec_.GroupSpec<"Convex", "admin", never, GroupSpec_.NamedAt<GroupSpec_.GroupSpec<"Convex", "auditLog", never, GroupSpec_.NamedAt<typeof admin_auditLog_queriesSpec, "queries">>, "auditLog"> | GroupSpec_.NamedAt<GroupSpec_.GroupSpec<"Convex", "customerNotifications", never, GroupSpec_.NamedAt<typeof admin_customerNotifications_admissionSpec, "admission"> | GroupSpec_.NamedAt<typeof admin_customerNotifications_cancelSpec, "cancel"> | GroupSpec_.NamedAt<typeof admin_customerNotifications_observeSpec, "observe"> | GroupSpec_.NamedAt<typeof admin_customerNotifications_sendSpec, "send">>, "customerNotifications"> | GroupSpec_.NamedAt<GroupSpec_.GroupSpec<"Convex", "founderWelcome", never, GroupSpec_.NamedAt<typeof admin_founderWelcome_mutationsSpec, "mutations"> | GroupSpec_.NamedAt<typeof admin_founderWelcome_queriesSpec, "queries">>, "founderWelcome"> | GroupSpec_.NamedAt<GroupSpec_.GroupSpec<"Convex", "journey", never, GroupSpec_.NamedAt<typeof admin_journey_erasureSpec, "erasure"> | GroupSpec_.NamedAt<GroupSpec_.GroupSpec<"Convex", "sources", never, GroupSpec_.NamedAt<typeof admin_journey_sources_aiChatSpec, "aiChat"> | GroupSpec_.NamedAt<typeof admin_journey_sources_communitySpec, "community"> | GroupSpec_.NamedAt<typeof admin_journey_sources_supportSpec, "support">>, "sources">>, "journey"> | GroupSpec_.NamedAt<typeof admin_mutationsSpec, "mutations"> | GroupSpec_.NamedAt<GroupSpec_.GroupSpec<"Convex", "notificationPreferences", never, GroupSpec_.NamedAt<typeof admin_notificationPreferences_indexSpec, "index"> | GroupSpec_.NamedAt<typeof admin_notificationPreferences_mutationsSpec, "mutations"> | GroupSpec_.NamedAt<typeof admin_notificationPreferences_queriesSpec, "queries">>, "notificationPreferences"> | GroupSpec_.NamedAt<typeof admin_queriesSpec, "queries"> | GroupSpec_.NamedAt<GroupSpec_.GroupSpec<"Convex", "support", never, GroupSpec_.NamedAt<typeof admin_support_mutationsSpec, "mutations"> | GroupSpec_.NamedAt<typeof admin_support_notificationDeliverySpec, "notificationDelivery"> | GroupSpec_.NamedAt<typeof admin_support_notificationsSpec, "notifications"> | GroupSpec_.NamedAt<typeof admin_support_queriesSpec, "queries">>, "support">>, "admin">;
  readonly aiChat: GroupSpec_.NamedAt<GroupSpec_.GroupSpec<"Convex", "aiChat", never, GroupSpec_.NamedAt<typeof aiChat_activityMigrationSpec, "activityMigration"> | GroupSpec_.NamedAt<typeof aiChat_filesSpec, "files"> | GroupSpec_.NamedAt<typeof aiChat_messagesSpec, "messages"> | GroupSpec_.NamedAt<typeof aiChat_repliesSpec, "replies"> | GroupSpec_.NamedAt<typeof aiChat_threadsSpec, "threads"> | GroupSpec_.NamedAt<typeof aiChat_titlesSpec, "titles">>, "aiChat">;
  readonly aiUsage: GroupSpec_.NamedAt<GroupSpec_.GroupSpec<"Convex", "aiUsage", never, GroupSpec_.NamedAt<typeof aiUsage_recordSpec, "record">>, "aiUsage">;
  readonly auth: GroupSpec_.NamedAt<typeof authSpec, "auth">;
  readonly autumn: GroupSpec_.NamedAt<typeof autumnSpec, "autumn">;
  readonly capabilities: GroupSpec_.NamedAt<typeof capabilitiesSpec, "capabilities">;
  readonly emails: GroupSpec_.NamedAt<GroupSpec_.GroupSpec<"Convex", "emails", never, GroupSpec_.NamedAt<typeof emails_eventsSpec, "events"> | GroupSpec_.NamedAt<typeof emails_founderEmailBillingSpec, "founderEmailBilling"> | GroupSpec_.NamedAt<typeof emails_founderEmailErasureSpec, "founderEmailErasure"> | GroupSpec_.NamedAt<typeof emails_founderEmailLedgerSpec, "founderEmailLedger"> | GroupSpec_.NamedAt<typeof emails_founderEmailsSpec, "founderEmails"> | GroupSpec_.NamedAt<typeof emails_founderIncidentDeliverySpec, "founderIncidentDelivery"> | GroupSpec_.NamedAt<typeof emails_founderIncidentDraftsSpec, "founderIncidentDrafts"> | GroupSpec_.NamedAt<typeof emails_founderIncidentSendSpec, "founderIncidentSend"> | GroupSpec_.NamedAt<typeof emails_sendSpec, "send">>, "emails">;
  readonly files: GroupSpec_.NamedAt<GroupSpec_.GroupSpec<"Convex", "files", never, GroupSpec_.NamedAt<typeof files_cleanupSpec, "cleanup"> | GroupSpec_.NamedAt<typeof files_metadataSpec, "metadata"> | GroupSpec_.NamedAt<typeof files_ownersSpec, "owners"> | GroupSpec_.NamedAt<typeof files_vacuumSpec, "vacuum">>, "files">;
  readonly localDev: GroupSpec_.NamedAt<typeof localDevSpec, "localDev">;
  readonly messages: GroupSpec_.NamedAt<typeof messagesSpec, "messages">;
  readonly oauth: GroupSpec_.NamedAt<GroupSpec_.GroupSpec<"Convex", "oauth", never, GroupSpec_.NamedAt<typeof oauth_accessSpec, "access"> | GroupSpec_.NamedAt<typeof oauth_cleanupSpec, "cleanup"> | GroupSpec_.NamedAt<typeof oauth_connectionsSpec, "connections"> | GroupSpec_.NamedAt<typeof oauth_metadataSpec, "metadata">>, "oauth">;
  readonly organizations: GroupSpec_.NamedAt<GroupSpec_.GroupSpec<"Convex", "organizations", never, GroupSpec_.NamedAt<typeof organizations_mutationsSpec, "mutations"> | GroupSpec_.NamedAt<typeof organizations_provisioningMigrationSpec, "provisioningMigration"> | GroupSpec_.NamedAt<typeof organizations_queriesSpec, "queries">>, "organizations">;
  readonly password: GroupSpec_.NamedAt<typeof passwordSpec, "password">;
  readonly previewDev: GroupSpec_.NamedAt<typeof previewDevSpec, "previewDev">;
  readonly storage: GroupSpec_.NamedAt<typeof storageSpec, "storage">;
  readonly support: GroupSpec_.NamedAt<GroupSpec_.GroupSpec<"Convex", "support", never, GroupSpec_.NamedAt<typeof support_filesSpec, "files"> | GroupSpec_.NamedAt<typeof support_handoffSpec, "handoff"> | GroupSpec_.NamedAt<typeof support_messagesSpec, "messages"> | GroupSpec_.NamedAt<typeof support_migrationSpec, "migration"> | GroupSpec_.NamedAt<typeof support_promptStoreSpec, "promptStore"> | GroupSpec_.NamedAt<typeof support_rateLimitAlertsSpec, "rateLimitAlerts"> | GroupSpec_.NamedAt<typeof support_readStateSpec, "readState"> | GroupSpec_.NamedAt<typeof support_searchTextMigrationSpec, "searchTextMigration"> | GroupSpec_.NamedAt<typeof support_threadsSpec, "threads">>, "support">;
  readonly tests: GroupSpec_.NamedAt<typeof testsSpec, "tests">;
  readonly tours: GroupSpec_.NamedAt<typeof toursSpec, "tours">;
  readonly users: GroupSpec_.NamedAt<typeof usersSpec, "users">;
  readonly visitors: GroupSpec_.NamedAt<GroupSpec_.GroupSpec<"Convex", "visitors", never, GroupSpec_.NamedAt<typeof visitors_cleanupSpec, "cleanup"> | GroupSpec_.NamedAt<typeof visitors_sessionDataMigrationSpec, "sessionDataMigration">>, "visitors">;
}> = Spec.fromGroups({
  ["account"]: GroupSpec_.addGroupsAt(GroupSpec_.make(), {
    ["closure"]: account_closureSpec,
    ["devices"]: account_devicesSpec,
  }),
  ["admin"]: GroupSpec_.addGroupsAt(GroupSpec_.make(), {
    ["auditLog"]: GroupSpec_.addGroupsAt(GroupSpec_.make(), {
      ["queries"]: admin_auditLog_queriesSpec,
    }),
    ["customerNotifications"]: GroupSpec_.addGroupsAt(GroupSpec_.make(), {
      ["admission"]: admin_customerNotifications_admissionSpec,
      ["cancel"]: admin_customerNotifications_cancelSpec,
      ["observe"]: admin_customerNotifications_observeSpec,
      ["send"]: admin_customerNotifications_sendSpec,
    }),
    ["founderWelcome"]: GroupSpec_.addGroupsAt(GroupSpec_.make(), {
      ["mutations"]: admin_founderWelcome_mutationsSpec,
      ["queries"]: admin_founderWelcome_queriesSpec,
    }),
    ["journey"]: GroupSpec_.addGroupsAt(GroupSpec_.make(), {
      ["erasure"]: admin_journey_erasureSpec,
      ["sources"]: GroupSpec_.addGroupsAt(GroupSpec_.make(), {
        ["aiChat"]: admin_journey_sources_aiChatSpec,
        ["community"]: admin_journey_sources_communitySpec,
        ["support"]: admin_journey_sources_supportSpec,
      }),
    }),
    ["mutations"]: admin_mutationsSpec,
    ["notificationPreferences"]: GroupSpec_.addGroupsAt(GroupSpec_.make(), {
      ["index"]: admin_notificationPreferences_indexSpec,
      ["mutations"]: admin_notificationPreferences_mutationsSpec,
      ["queries"]: admin_notificationPreferences_queriesSpec,
    }),
    ["queries"]: admin_queriesSpec,
    ["support"]: GroupSpec_.addGroupsAt(GroupSpec_.make(), {
      ["mutations"]: admin_support_mutationsSpec,
      ["notificationDelivery"]: admin_support_notificationDeliverySpec,
      ["notifications"]: admin_support_notificationsSpec,
      ["queries"]: admin_support_queriesSpec,
    }),
  }),
  ["aiChat"]: GroupSpec_.addGroupsAt(GroupSpec_.make(), {
    ["activityMigration"]: aiChat_activityMigrationSpec,
    ["files"]: aiChat_filesSpec,
    ["messages"]: aiChat_messagesSpec,
    ["replies"]: aiChat_repliesSpec,
    ["threads"]: aiChat_threadsSpec,
    ["titles"]: aiChat_titlesSpec,
  }),
  ["aiUsage"]: GroupSpec_.addGroupsAt(GroupSpec_.make(), {
    ["record"]: aiUsage_recordSpec,
  }),
  ["auth"]: authSpec,
  ["autumn"]: autumnSpec,
  ["capabilities"]: capabilitiesSpec,
  ["emails"]: GroupSpec_.addGroupsAt(GroupSpec_.make(), {
    ["events"]: emails_eventsSpec,
    ["founderEmailBilling"]: emails_founderEmailBillingSpec,
    ["founderEmailErasure"]: emails_founderEmailErasureSpec,
    ["founderEmailLedger"]: emails_founderEmailLedgerSpec,
    ["founderEmails"]: emails_founderEmailsSpec,
    ["founderIncidentDelivery"]: emails_founderIncidentDeliverySpec,
    ["founderIncidentDrafts"]: emails_founderIncidentDraftsSpec,
    ["founderIncidentSend"]: emails_founderIncidentSendSpec,
    ["send"]: emails_sendSpec,
  }),
  ["files"]: GroupSpec_.addGroupsAt(GroupSpec_.make(), {
    ["cleanup"]: files_cleanupSpec,
    ["metadata"]: files_metadataSpec,
    ["owners"]: files_ownersSpec,
    ["vacuum"]: files_vacuumSpec,
  }),
  ["localDev"]: localDevSpec,
  ["messages"]: messagesSpec,
  ["oauth"]: GroupSpec_.addGroupsAt(GroupSpec_.make(), {
    ["access"]: oauth_accessSpec,
    ["cleanup"]: oauth_cleanupSpec,
    ["connections"]: oauth_connectionsSpec,
    ["metadata"]: oauth_metadataSpec,
  }),
  ["organizations"]: GroupSpec_.addGroupsAt(GroupSpec_.make(), {
    ["mutations"]: organizations_mutationsSpec,
    ["provisioningMigration"]: organizations_provisioningMigrationSpec,
    ["queries"]: organizations_queriesSpec,
  }),
  ["password"]: passwordSpec,
  ["previewDev"]: previewDevSpec,
  ["storage"]: storageSpec,
  ["support"]: GroupSpec_.addGroupsAt(GroupSpec_.make(), {
    ["files"]: support_filesSpec,
    ["handoff"]: support_handoffSpec,
    ["messages"]: support_messagesSpec,
    ["migration"]: support_migrationSpec,
    ["promptStore"]: support_promptStoreSpec,
    ["rateLimitAlerts"]: support_rateLimitAlertsSpec,
    ["readState"]: support_readStateSpec,
    ["searchTextMigration"]: support_searchTextMigrationSpec,
    ["threads"]: support_threadsSpec,
  }),
  ["tests"]: testsSpec,
  ["tours"]: toursSpec,
  ["users"]: usersSpec,
  ["visitors"]: GroupSpec_.addGroupsAt(GroupSpec_.make(), {
    ["cleanup"]: visitors_cleanupSpec,
    ["sessionDataMigration"]: visitors_sessionDataMigrationSpec,
  }),
}) as typeof spec;

export default spec;
