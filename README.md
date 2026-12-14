# WhatsApp Web Tool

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
