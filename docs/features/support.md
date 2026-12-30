# Customer support

A support chat sits on every page. An AI agent answers product questions, collects bug reports, and walks users through setup. Users can attach images or PDFs and mark up a screenshot of the page before they send it.

When a question needs a human, the thread moves to you. Admins work threads in a three-pane support dashboard at `/admin/support` with assignment, priority levels, internal notes, and status tracking, and the user gets an email when an admin replies.

The agent runs on [Convex Agent](https://www.convex.dev/components/agent) with models from [OpenRouter](https://openrouter.ai/). Its behaviour starts from a seed prompt you rewrite for your product.

## Close a ticket with a command

You can close a ticket without a session in the dashboard. You need access to the deployment for that, so a client cannot do it. The thread ID is the `thread` value in the URL of the open ticket in `/admin/support`.

```bash
bunx convex run admin/support/mutations:closeThread '{"threadId":"<id>","reason":"Fixed in the latest release"}' --prod
```

- The ticket gets the status Done, and a pending email to the admins about it is cancelled.
- Admins see the reason in the ticket details. Customers never see it.
- The output has the newest message the customer wrote, or `null` when there is none. If you did not know that message, open the ticket again in the dashboard.
- A ticket that is already closed stays as it is. An unknown ID ends with `ADMIN_SUPPORT_THREAD_NOT_FOUND`.

The ticket opens again when the customer writes or asks for the team, and the reason is then gone. The next email to the admins has the customer's recent messages, because no admin may have seen the first one.

Your own mutation closes a ticket with `closeSupportThread(ctx, { threadId, reason })` from [`threadLifecycle.ts`](../../packages/backend/confect/support/threadLifecycle.ts).

## Who can open an uploaded file

Support and AI chat attachments live in Convex file storage. The browser gets each file as a storage URL from `ctx.storage.getUrl`. That URL is a bearer link: anyone who holds it can download the file without signing in, and it never expires.

- The app decides who receives a URL. `fileOwners` decides who may attach a file to a message, and thread access decides who sees it in a transcript. Admins see the URLs in every support transcript.
- Deleting the stored file is the only revocation. Convex then answers the old URL with 404. Copies already downloaded stay with their holders, and browsers may cache the file for 30 days.
- The text preview actions `support/files:getAttachmentText` and `aiChat/files:getAttachmentText` take a URL. They grant nothing beyond what the URL already grants.

Profile images follow the same model: `/files/inline?token=…` is a permanent link that redirects to the storage URL.

A fork that needs per-user, revocable access serves files through an authenticated HTTP route, and stops sending storage URLs to clients. The route grants a sent attachment to everyone who may read its thread. File ownership alone is too narrow: an admin's attachment belongs to the admin, and the customer still reads it. That change reaches uploads, message rendering, previews, and the file parts sent to the model.

## How long a visitor keeps the chat

A visitor without an account gets a Better Auth anonymous session when they start a chat. The session lasts 180 days, and the 180 days start again at most once a day while the visitor uses the site. An account session lasts 7 days.

- Anyone who uses the same browser can open the chat until the session ends.
- The session row of a visitor holds no IP address and no user agent. Each deploy waits for the data migration `visitors/sessionDataMigration`, which clears both once from rows of an older version.
- A visitor without a chat, a file or a note is deleted 6 to 14 days after the last visit. An open tab gets a new visitor with the next message if its composer was closed until then. A tab with an open composer keeps the chat of the deleted visitor, and its messages fail until a reload.
- The lifetime is `VISITOR_SESSION_SECONDS` in [`authServer.ts`](../../packages/backend/confect/authServer.ts). When you change it, change the number of days in the [privacy policy](../../apps/web/src/lib/content/legal/privacy.md) too.
- A server-side request to `/api/auth/get-session` or `/api/auth/convex/token` passes `?disableRefresh=true`. Without it the server renews the session row, and the browser can miss the new cookie.

## Where to start in the code

- [`packages/backend/confect/support/instructions.txt`](../../packages/backend/confect/support/instructions.txt): the seed prompt
- [`packages/backend/confect/support/`](../../packages/backend/confect/support/): the thread, message and handoff functions with their Confect groups, the agent, its tools, and the thread lifecycle helpers
- [`apps/web/src/lib/components/customer-support/`](../../apps/web/src/lib/components/customer-support/): the chat users see
- [Support dashboard](../../apps/web/src/routes/%5B%5Blang%5D%5D/admin/support/)
- [Screenshot proxy setup](../setup/customer-support/screenshot-proxy-setup.md): needed only when screenshots must include external images
- [Optimize the support prompt](../recipes/optimize-support-prompt.md): an optional recipe once you have resolved tickets
- [Environment variables](../reference/environment.md): `OPENROUTER_API_KEY`
