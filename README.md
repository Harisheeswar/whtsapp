# WhatsApp Web Tool

## Render connection mode

Render defaults to the Baileys socket client to avoid running Chromium on a 512 MiB service. Set WA_ENGINE=browser to opt back into Chromium on a larger instance. Local startup defaults to browser mode. APP_PASSWORD is required on Render. Both modes use unofficial WhatsApp clients and may stop working after upstream changes.

Link the new device once using QR or a phone code. The socket session is separate from the existing browser profile, under DATA_DIR/profile/socket-auth on Docker. It is sensitive. Keep it out of Git and logs. Free instances without a persistent disk can require a new link after replacement. Full history is requested when linking. WhatsApp decides what is shared. Socket mode requires Node 22.13+ with node:sqlite. A private temporary SQLite database holds synced messages per active session, including older rows beyond the 5,000-message or 12 MiB memory cache. Temporary storage is limited by available disk and is lost on logout or process restart. It is not a backup.

Use the phone icon at the end of the chat pages to request all available history. Keep the phone online. In Claude, ask “Use request_older_messages for IZONIS Chennai - Goa Medical without a date. Continue through older batches while the oldest timestamp advances.” For a particular day, use read_messages_by_date with YYYY-MM-DD in India time and follow nextOffset until null. Requests use 50 messages per batch and continue into earlier history only while the oldest timestamp advances, stopping after 100 batches or about 30 seconds without progress. Check the oldest timestamp before requesting another run. A date in range can still have gaps. Search covers synchronized messages only. Older history and detailed receipts or group information may be incomplete.

GET /api/health reports the active engine and phase. A qr phase means the service is waiting for a scan. Only ready indicates a connected account.


See [setup and deployment](README.txt) and the [Render blueprint](render.yaml).
Run `npm ci`, then `npm test` and `npm start`. Deploy the entire repository, including
both files under [public](public). The Docker image copies them from the build context.
A healthy /api/health response alone does not check these files.

## Two separate sign-ins

1. [server.js](server.js) serves the HTML, CSS and JavaScript publicly. [app.js](public/app.js)
   calls GET /api/auth/check. With APP_PASSWORD set, an anonymous browser sees only
   the unlock form. The server checks access again on protected API requests.
2. The form posts the password as JSON to /api/auth/login over the current origin.
   Use HTTPS. The client clears the input and does not persist the password.
   The server trims the configured password and compares equal-length byte strings
   using timingSafeEqual. An incorrect password returns 401.
3. Success sets wa_session for seven days at path /. It is an HttpOnly cookie containing
   an expiry and an HMAC-SHA256 signature. The signing key is SHA-256 of APP_PASSWORD.
   There is no session database or refresh token. HTTPS sets Secure and SameSite=None.
   Local HTTP sets SameSite=Lax. The browser sends the cookie automatically.
4. The browser fetches /api/status and opens /api/events for live updates.
   If WhatsApp needs linking, scan the QR with Linked Devices or request a code via
   POST /api/pair-code. Treat both as secrets. The server runs whatsapp-web.js
   with Chromium and LocalAuth. On Render the profile lives in /data/profile
   when DATA_DIR=/data. A persistent disk lets it survive redeploys.
   The server waits for the ready event before allowing chat operations in [core.js](core.js).
5. **Lock** posts to /api/auth/logout and clears this browser cookie. It leaves WhatsApp
   linked. A copied cookie remains valid until expiry or password rotation. **Unlink WhatsApp**
   in account settings calls /api/logout and disconnects the shared WhatsApp client.

## Deployment checks

- Set a long random APP_PASSWORD before exposing the service. The blueprint requests a
  generated value. Verify it in the actual Render service. With no password, requests
  with a matching or absent Origin can access the API even if an API token is set.
- With password protection enabled, the server also accepts the password or optional
  apiToken via X-API-Key or the token query parameter. Prefer the header because URLs
  can enter logs and browser history. [store.js](store.js) saves apiToken in plaintext
  in config.json. Config, status and state events return configuration to authenticated
  clients. Treat the disk and all clients as trusted.
- The existing allowAnyEmbed default permits arbitrary framing and credentialed
  cross-origin requests. Set it to false and restrict embedOrigins to trusted origins
  in the server configuration before using sensitive data. Avoid sharing one instance
  with unrelated users. All sessions use the same WhatsApp account.
- Verify that /public/styles.css and /public/app.js return 200, then open a private
  browser window. Expect the password form first, then pairing or existing chats.

## Connect Claude or ChatGPT via MCP

Use the **Streamable HTTP** URL `https://whtsapp-focv.onrender.com/mcp` with **OAuth**.
The website at / remains the place to link the phone. /api/events is the website's
event stream and does not implement MCP.

1. Deploy the entire repository with Node 22, `npm ci` and `npm start` or the included Dockerfile.
   Use a single instance. Set a strong APP_PASSWORD in Render. The public HTTPS origin
   comes from RENDER_EXTERNAL_URL. For a custom domain, set MCP_PUBLIC_URL to the
   exact HTTPS origin without a path. Keep the server clock accurate.
2. Open the website and link WhatsApp. In Claude or ChatGPT create a
   connector using the URL above. Choose OAuth with dynamic client registration,
   leaving manual client ID and secret fields empty. The accepted callbacks are
   https://chatgpt.com/connector_platform_oauth_redirect and https://claude.ai/api/mcp/auth_callback. Each registration is bound to one callback. In Claude select Automatic registration (DCR).
3. On your own Render domain, confirm **Connect Claude** or **Connect ChatGPT** with the website access password.
   Do not enter the password into chat or the MCP URL. Start with “Check my WhatsApp
   connection” or “List my unread chats.” A normal browser GET of /mcp returns 401
   with a WWW-Authenticate challenge until authorized. 503 means configuration is missing.
4. The tools are connection_status, list_chats, read_messages, search_messages,
   search_contacts, get_profile_picture, get_attachment (up to 2 MiB returned) plus send_message and prepare_message.
   For either connector, send_message sends one text immediately without a
   review link. The client may still ask for confirmation. An authorized token
   can send messages, so only grant access to a trusted client. If sending
   times out, check the conversation before retrying.
   Ask for a draft to use prepare_message instead.
   A draft does not send anything. Open the private five-minute review link,
   verify the exact chat ID and text, and enter the access password to send once.
   Anyone holding that link can view the draft until it expires. Never share the link.
   There is no MCP bulk-send or delete tool.

### Access and privacy

The whatsapp scope covers reads across the shared linked account as well as drafting and sending texts.
Only connect your own Claude or ChatGPT account. Requested chat data and attachments are
returned to the connected client. Treat messages and files as untrusted content.
The OAuth endpoints require PKCE S256 and reject mismatched resource URLs. Claude may omit the resource for this single-resource server.
Access tokens last up to one hour. Rotating refresh tokens expire seven days
after consent at the latest. Grants and pending approvals live in memory.
Restarting the server, unlinking WhatsApp or a WhatsApp disconnect clears them.
Reconnect after redeployment. Locking the website alone does not revoke MCP.
Website cookies, API keys and query-string tokens are not accepted at /mcp.

Run `npm test` for the existing app suite plus a local MCP client test using
a simulated WhatsApp account. No real messages are sent by the tests.


### Chat history and photos

All includes archived conversations. The bulk picker still starts with active chats.
Use the up arrow to load older messages and the down arrow to return to recent
messages when browsing older pages. Search within a chat covers the loaded page.
Photos load as chat rows appear. Initials remain when photos are private or unavailable.
For MCP, follow list_chats.nextOffset until null. Increase read_messages offset by
the page size for older messages. get_profile_picture returns a private temporary URL.

## Individual accounts on one server

Use AUTH_MODE=accounts to replace the shared web password. This mode uses
MongoDB for registration, salted scrypt password hashes, hashed recovery and
invitation codes, random profile identifiers and a private MCP signing key.
No Google account, email provider or SMS is needed.

1. Set MONGODB_URI privately on Render. Use a dedicated database user with
   read/write access to whatsapp_helper. Keep the connection string out of Git,
   screenshots and chat. Allow the Render service's outbound addresses.
2. Set REGISTRATION_CODES to comma-separated random secrets, one per person.
   Use at least 16 characters each. Generate each independently with a password
   manager. Never use the shared app password. A unique index enforces one account
   per code. Removing unused codes stops those invitations.
3. Keep MCP_PUBLIC_URL set to your HTTPS origin. Set AUTH_MODE to accounts when
   ready to deploy. The server refuses to start in this mode without MongoDB.
   The old mode remains available for rollback with APP_PASSWORD until removed.
4. Open the website, choose Register, and store the one-time recovery code
   privately. Forgot password requires the username and recovery code and
   issues a replacement. Reset invalidates the user's browser and connector
   sessions. Losing both the code and password prevents self-service recovery.
5. Each person signs in, links their own WhatsApp phone and connects Claude
   or ChatGPT using /mcp in the signed-in browser. Check the username on the
   consent screen. Authorized connectors can read and send directly.

Run a single instance. MAX_ACTIVE_USERS defaults to two loaded WhatsApp clients
per process. Lock signs out the browser while WhatsApp stays linked. Restarting
clears browser sessions and MCP grants. Without WA_STORAGE_KEY, device keys and settings
remain under DATA_DIR/users and history is temporary.

### Optional encrypted Atlas storage in accounts mode

Before switching, preserve any important messages on your phone. Deployment
replaces the old process. This release cannot import an earlier process's
in-memory messages or device files. Expect to link once more. All account users
on this instance will have encrypted storage enabled. Get agreement first.

Generate a new random 32-byte key in a password manager (64 hexadecimal
characters). Store a separate secure backup. Set WA_STORAGE_KEY as a private
Render environment variable alongside MONGODB_URI. Never put it in Git, logs or
chat. Keep the same value across deploys. Removing it switches back to local
storage and changing it prevents recovery. Use one instance only.

The wa_vault collection holds AES-256-GCM encrypted WhatsApp device credentials,
protocol keys and synced message rows, with an HKDF key per app account. Metadata
includes opaque record identifiers, types and sizes. The running app can decrypt
the data. Restrict access to both Render and Atlas. An active process still uses
temporary SQLite. This is not a permanent media backup. After restart sign in
to reload the linked device and history. Browser sessions and Claude grants
still require fresh authorization. Settings remain local.

Locking the web app keeps the encrypted data. Unlinking WhatsApp or receiving a
device logout clears the account's vault. Deletions received while connected
remove corresponding records. Monitor Atlas capacity and storage warnings.
A crash or database outage can lose pending writes. Verify with a test account
and a controlled restart before relying on persistence.
