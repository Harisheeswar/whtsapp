# WhatsApp Web Tool

## Render connection mode

Render defaults to the Baileys socket client to avoid running Chromium on a 512 MiB service. Set WA_ENGINE=browser to opt back into Chromium on a larger instance. Local startup defaults to browser mode. APP_PASSWORD is required on Render. Both modes use unofficial WhatsApp clients and may stop working after upstream changes.

Link the new device once using QR or a phone code. The socket session is separate from the existing browser profile, under DATA_DIR/profile/socket-auth on Docker. It is sensitive. Keep it out of Git and logs. Free instances without a persistent disk can require a new link after replacement. Full history is requested when linking. WhatsApp decides what is shared. Chat history is held in memory (up to 5,000 messages or 12 MiB of serialized rows). Search covers synchronized messages only. Older history and detailed receipts or group information may be incomplete.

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

## Invite-only Google mode

Use one server process on a private data directory. Start with two invited users.
Each signed-in account creates a WhatsApp socket and its own in-memory history cache.
Capacity depends on memory and history size. This mode uses per-user files under
DATA_DIR/users, keyed by the hash of Google's stable subject identifier. Treat
these directories as secrets. Without a persistent disk each deployment can
require fresh phone pairing. There is no MongoDB dependency or automatic migration
of the old shared profile.

1. Create a Google web OAuth client. Register the exact HTTPS origin followed by
   /auth/google/callback as its authorized redirect URI.
2. Set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET privately in the service environment.
   Set GOOGLE_ALLOWED_EMAILS to a comma-separated list of invited Google addresses.
   Set MCP_PUBLIC_URL to the HTTPS origin and AUTH_MODE to google. Deploy the new code.
   Google mode ignores APP_PASSWORD. Remove it after verifying Google login.
3. Each user signs in on the website, pairs their own phone, then connects Claude
   or ChatGPT using /mcp from the same signed-in browser. Check the email on the
   consent form. Authorized connectors can read and send directly.
4. Lock signs out the browser. Disconnect WhatsApp to invalidate that user's
   connectors. Browser sessions last up to a day. Process restarts clear all
   browser and MCP sessions. Remove an email and restart to withdraw an invitation.
