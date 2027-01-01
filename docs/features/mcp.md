# Remote MCP

Users connect an MCP app such as Claude Code or ChatGPT to their account. The app signs the user in through the template's own OAuth authorization server, the user picks what the app may do, and the app then calls tools that act as that user. The user sees each connection in the settings and can revoke it there.

## What ships

- **The endpoint.** `/mcp` on the Convex site URL, or on `MCP_PUBLIC_ORIGIN` when that variable is set. It serves the MCP protocol revision `2026-07-28` and no earlier revision. A request without a valid bearer token gets HTTP 401 with a `WWW-Authenticate` challenge that points to the protected resource metadata.
- **Two metadata documents.** The protected resource metadata at `/.well-known/oauth-protected-resource/mcp` (also at `/.well-known/oauth-protected-resource`) names the resource URL, the authorization server and the scopes `mcp:read`, `mcp:write` and `offline_access`. The authorization server metadata at `/.well-known/oauth-authorization-server/api/auth` on the app's origin names the authorization, token and registration endpoints. Clients find both on their own from the 401 challenge.
- **A server card.** `/.well-known/mcp/server-card.json` on the app's origin names the endpoint, and `/llms.txt` links the card, so an agent that only knows the site finds the server.
- **Three demo tools.** `get_account` returns the user's id, name, email address and profile picture. `list_community_messages` returns the latest 100 messages of the community chat. `post_community_message` posts a message to the community chat as the user.
- **One demo event type.** `community_message.posted` tells a subscribed client that a message appeared in the community chat, see [Events](#events).
- **Two access scopes.** `mcp:read` lets an app use the read-only tools. `mcp:write` together with `mcp:read` lets it use every tool. A client that also asks for `offline_access` gets a refresh token.
- **Consent.** The consent page lists each tool as one sentence. When the app asked for `mcp:write`, the user can untick the change line and give view-only access.
- **Settings.** The Apps tab at `/app/settings?tab=apps` shows the MCP URL with a copy button, one block per connected app with its access level, its last use in days and the date it connected, and a Revoke button.

## Clients

The endpoint runs on Effect's request-scoped MCP layer, which serves only the sessionless revision `2026-07-28`. Measured on 2026-11-27:

| Client                                 | What it sends                                                  | Result                                                            |
| -------------------------------------- | -------------------------------------------------------------- | ----------------------------------------------------------------- |
| Claude Code 2.1.331                    | `server/discover` with `2026-07-28`                            | connects, lists and calls tools                                   |
| ChatGPT connector (`openai-mcp/1.0.0`) | `server/discover` with `2026-07-28`                            | connects, lists and calls tools                                   |
| claude.ai connector                    | its add and connect check sends `initialize` with `2025-11-25` | HTTP 400 at the check, the page shows "Couldn't check the server" |
| Codex 0.172.0                          | `initialize` with `2025-06-18`                                 | HTTP 400, no tool                                                 |
| Cursor CLI 2026.11.19                  | `initialize` with `2025-11-25`                                 | HTTP 400, "Connection failed"                                     |

The origin check comes first, then the bearer check. A request from a foreign origin gets HTTP 403. An `OPTIONS` request from the app's own origin or without an `Origin` header gets HTTP 204 without a token. A `POST`, `GET` or `DELETE` without a valid token gets the 401 challenge whatever it carries. Past both checks, the `initialize` of an earlier revision, sent with `Content-Type: application/json` and `Accept: application/json, text/event-stream`, gets HTTP 400 with a JSON-RPC error in the body, whose `id` repeats the id of the request:

- `initialize` without the `MCP-Protocol-Version` header: `{"jsonrpc":"2.0","id":1,"error":{"code":-32020,"message":"MCP-Protocol-Version header is required"}}`
- `initialize` with the header `2025-11-25`: `{"jsonrpc":"2.0","id":1,"error":{"code":-32602,"message":"Required request metadata is missing"}}`

Past both checks, `GET` and `DELETE` get HTTP 405 with `Allow: POST`.

The Apps tab therefore names Claude Code and ChatGPT. An app that starts with `initialize` connects only after `/mcp` serves an earlier revision, and no Effect release offers that for a request-scoped endpoint: `McpServer.layerHttpRequestScoped` rejects the adapters of earlier revisions up to `effect@4.2.3`. [`Effect-TS/effect` pull request 10075](https://github.com/Effect-TS/effect/pull/10075) would have accepted them and was closed without a merge on 2026-12-26. Effect's long-lived `McpServer.layerHttp` does not help on Convex: its sessions live in process memory, and on a deployed Convex HTTP action every request after `initialize` gets HTTP 404.

## Adding a tool

1. Declare the tool with `Tool.make` from `effect/ai` in a file under [`packages/backend/confect/mcp/tools/`](../../packages/backend/confect/mcp/tools/). List `McpPrincipal` and the runners its handler uses under `dependencies`, group the tool in a `Toolkit`, and give the toolkit a handler layer.
2. Give the backend function the tool calls an internal twin named `<function>As`. The twin takes a `userId`, loads that user with `actingUser(userId)` from [`RequireUser.impl.ts`](../../packages/backend/confect/middleware/RequireUser.impl.ts), and runs the same Effect as the public function. A missing or banned user fails with `Unauthenticated`.
3. Add the toolkit to `AppToolkit` and its handler layer to `AppToolkitLive` in [`toolkit.ts`](../../packages/backend/confect/mcp/toolkit.ts).
4. Add an entry to [`packages/backend/shared/mcp/capabilities.ts`](../../packages/backend/shared/mcp/capabilities.ts), with level `view` for a read-only tool and `change` for any other, and add its sentence under `mcp.capability.<tool name>` to all four files in `packages/product-config/src/i18n/`.

`packages/backend/confect/mcp/capabilities.test.ts` in the full template fails until every tool of `AppToolkit` has exactly one entry at the level its annotation implies and every locale has its sentence.

The demo tool `get_account` shows the shape:

```ts
export const GetAccount = Tool.make('get_account', {
	description:
		'Returns the signed-in account: its id, name, email address and profile picture URL.',
	success: Schema.Struct({
		userId: Schema.String,
		name: Schema.String,
		email: Schema.String,
		image: Schema.NullOr(Schema.String)
	}),
	failure: UnauthenticatedCodec,
	dependencies: [McpPrincipal, QueryRunner]
})
	.annotate(Tool.Title, 'Get account')
	.annotate(Tool.Readonly, true)
	.annotate(Tool.Destructive, false)
	.annotate(Tool.Idempotent, true)
	.annotate(Tool.OpenWorld, false);

export const AccountTools = Toolkit.make(GetAccount);
```

The tool registry is built once when the deployment loads the HTTP module and serves every request. A handler therefore reads `McpPrincipal` and the runners inside its own Effect, on every call. It reads the user through `users:viewerAs` with the id of the token's user. A tool never receives a user id from the client.

A handler runs on Effect's synchronous scheduler, which does not yield to the event loop. A handler awaits I/O such as a query or a mutation and runs no long CPU-bound loop.

## Tool results and errors

- A success returns the encoded value as `structuredContent` and the same value as one JSON text block.
- A declared failure returns `isError: true` with one text block: the failure's `message` when it has a non-empty one, else its encoded fields as JSON. Both reach the model, so a tool declares only failures whose fields and message the model may read. Give a failure a `message` to send prose instead of its fields.
- A defect or an undeclared failure returns `isError: true` with the text `Tool execution failed due to an internal server error.` The cause goes to the deployment log at level ERROR and never to the client.

## Events

The endpoint offers the [MCP Events extension](https://modelcontextprotocol.io/extensions/events/overview) `io.modelcontextprotocol/events`. A client lists the event types with `events/list` and asks for new events with `events/poll`. A person can then tell the agent to subscribe to new community messages, and the agent starts working when one arrives.

- **Delivery is poll.** `events/stream` and `events/subscribe` answer `-32026`. A poll holds no connection open and leaves no state on the server: the client keeps the cursor.
- **An event arrives 20 to 35 seconds after it happened.** The endpoint asks for a poll every 15 seconds and returns events that are at least 20 seconds old. Convex stamps a row when its mutation starts and shows it when the mutation commits, so a newer stamp can become visible first. After 20 seconds every older stamp has committed, and the cursor passes no event that is still on its way. `maxAgeMs` counts from the moment an event is 20 seconds old, so give it more than the 15 seconds between two polls.
- **A cursor reaches back one day at most.** A client that was away longer gets the events of the last 24 hours with `truncated: true`. The tool returns the current state.
- **A subscription costs function calls while nothing happens.** An empty poll runs one HTTP action and two queries, about 17,000 runs per day and subscription at one poll every 15 seconds. `POLL_INTERVAL` in [`events.ts`](../../packages/backend/confect/mcp/events.ts) sets the pace.
- **One answer holds at most 50 events and about 64 KiB.** `hasMore` tells the client to ask for the rest at once.
- **Every event type takes an `intent`.** The client can say in up to 500 characters why it subscribes, and each event returns that text in its data.
- **Polls pass the same checks as tool calls.** Each one checks the origin, the token, the consent, the body limit and the [access rule](#access-rule). An event type names the tool that reads the same data. A client that may not call that tool does not see the event type, and its poll gets HTTP 403 with the `insufficient_scope` challenge, or `-32024` when a rule other than a scope refuses it. After Revoke, a poll gets HTTP 401.

Claude Code subscribes to events in a [public beta](https://code.claude.com/docs/en/mcp#subscribe-to-events-from-an-mcp-server) that needs `CLAUDE_CODE_EXPERIMENTAL_MCP_EVENTS=1`.

### Adding an event type

1. Give the table an index that starts with the time the event became visible to readers, and set that field with `Date.now()` in the mutation that publishes the row. `_creationTime` alone fits only rows that are visible from their insert on.
2. Write an internal query that takes `userId`, `after`, `before` and `limit`, loads the user with `actingUser(userId)` and reads one page of that index with `getPage`. `publishedAs` in [`messages.impl.ts`](../../packages/backend/confect/messages.impl.ts) is the example. An index that starts with an equality field, such as `organizationId`, puts its value in front of both index keys. Return as `next` the position of the last row the query read when more rows remain, else `null`. With an argument that filters rows this position can lie behind the last event, and the next poll goes on from there.
3. Declare the event with `defineEvent` next to its tools, as `CommunityMessagePosted` in [`tools/community.ts`](../../packages/backend/confect/mcp/tools/community.ts) does, and add it to `AppEvents` in [`toolkit.ts`](../../packages/backend/confect/mcp/toolkit.ts). `reads` names the tool whose access the event follows. Keep the payload to what an agent needs to decide whether to look closer.

A published event type changes only by new optional fields, because clients keep subscriptions across a deploy. Give a breaking change a new name.

## Access rule

A tool annotated `Tool.Readonly` needs `mcp:read`. Every other tool needs `mcp:read` and `mcp:write`. A tool without the annotation counts as a write. A token lists only the tools its scopes allow. A `tools/call` for any other tool, sent with the literal tool name in the `Mcp-Name` header, gets HTTP 403 with an `insufficient_scope` challenge before the tool runs. Any other call of a hidden tool gets the JSON-RPC error `-32602` in an HTTP 200, and its handler does not run either. The scopes a token carries are capped by the user's current consent, so narrowing the consent also narrows tokens issued before.

The rule is the `McpAccess` service in [`access.ts`](../../packages/backend/confect/mcp/access.ts), and the 403 check and the tool list both ask it. A downstream with a rule that is no OAuth scope passes its own `McpAccess` layer as `access` to `mcpRoutes`. A tool that rule refuses is hidden, and a call of it gets the JSON-RPC error `-32602`.

## Connections

- Signing out ends no connection. Access tokens issued in that browser session stop working, and a client with a refresh token gets a new access token from it.
- Revoke in the Apps tab ends the connection. Every token of that app stops working, and the app has to go through consent again.
- Narrowing a connection on the consent page also stops the refresh token of the wider grant.
- When a client presents a refresh token that was already used, or presents it again after Revoke or a narrowing refused it once, the authorization server deletes every refresh token of that app for that user and the access tokens issued with them. The user then connects the app again.
- Revoking one app asks every other app of that user for consent again on its next authorization. Once an app has authorized again, the tokens it held before stop working.

## Client registration

Any caller can register a client through dynamic client registration without signing in. One deployment-wide limit of 60 registrations per clock hour applies. When it is used up, registration answers HTTP 429 with `too_many_requests` until the next hour starts. Existing connections and their tokens keep working, because the limit applies only to the registration endpoint.

The consent page shows the name the client chose at registration, or "An app" when it chose none.

The page also shows the destination of the access: the host of the redirect address, or "An app on this device" for a loopback address, an address without a host whose scheme has reverse-domain form, such as `com.example.app:/callback`, and the scheme of a known app such as `cursor://`. Each app scheme is its own destination. A client whose registered addresses lead to one destination gets the page once, and a loopback address may change its port. A client with several destinations gets the page on every new connection, and `prompt=none` answers `consent_required`. When the person allows fewer permissions there, earlier connections of that client that hold more cannot renew and have to connect again. Any other address gets no consent, including one with a reverse-domain scheme and a host, such as `com.example.app://host/callback`. `KNOWN_APP_SCHEMES` in `packages/backend/shared/mcp/consent-destination.ts` lists the known apps.

## Long-running tools

Convex cloud sends no response header before the first byte of the body, so a client's header timeout covers the whole run of a tool. A slow tool can meet that timeout. Put a long operation into one tool that starts it and one tool that reads its state.

## Request body

A `POST` that passes the origin check and the bearer check with a body over 1,048,576 bytes gets HTTP 413. Both checks come first: the same body gets 403 from a foreign origin and 401 without a valid token. Before the endpoint answers 403, 401 or 413, it reads and discards the body, up to 16 MiB, because on Convex cloud a 401 that left a declared body unread reached the client as a Cloudflare 520 in 10 of 10 runs. One case differs: a chunked body is cancelled after the first chunk that takes the total over the limit, and its 413 leaves without the rest.

## Configuration

- `MCP_PUBLIC_ORIGIN` (Convex backend, optional): the origin of the endpoint when Convex HTTP actions are served under a custom domain. It changes the resource URL in the protected resource metadata, the metadata URL in the 401 challenge, the resource new clients are linked to at registration, and the URL the Apps tab shows. The endpoint accepts tokens for both the Convex site URL and this origin.
- The app's own origin: set `MCP_PUBLIC_ORIGIN` to the origin of `SITE_URL`. The app forwards `/mcp` to the Convex endpoint without the caller's cookies, and serves the protected resource metadata at both paths. While the metadata names another origin, the app answers `/mcp` and both metadata paths with 404. A client registered for the Convex URL registers again before it uses the app URL.
- Browser origins: a request without an `Origin` header proceeds, a request from the app's own origin gets CORS headers on every response, an internal error (HTTP 500) included, and any other origin gets HTTP 403. Add further origins to `ALLOWED_BROWSER_ORIGINS` in [`packages/backend/confect/oauth/resource.ts`](../../packages/backend/confect/oauth/resource.ts).
- `post_community_message` runs the same code as the community chat, so it needs [billing](billing.md) configured. Without it the tool returns `Tool execution failed due to an internal server error.`

## Where to start in the code

- [`packages/backend/confect/mcp/endpoint.ts`](../../packages/backend/confect/mcp/endpoint.ts): the MCP layer, the guard in front of it (origin, bearer check, last use, body limit, scope check) and the protected resource metadata
- [`packages/backend/confect/mcp/toolkit.ts`](../../packages/backend/confect/mcp/toolkit.ts) and [`tools/`](../../packages/backend/confect/mcp/tools/): the tools and event types
- [`packages/backend/confect/mcp/events.ts`](../../packages/backend/confect/mcp/events.ts): `defineEvent` and the answers to `events/list` and `events/poll`
- [`packages/backend/confect/oauth/`](../../packages/backend/confect/oauth/): the authorization server options, the token check and the connections
- [Consent page](../../apps/web/src/routes/%5B%5Blang%5D%5D/%28auth%29/oauth/consent/) and [Apps tab](../../apps/web/src/routes/%5B%5Blang%5D%5D/app/settings/connected-apps-settings.svelte)
- [Decision record](../decisions/2026-11-27-remote-mcp-on-the-oauth-provider.md): why the endpoint is built this way
