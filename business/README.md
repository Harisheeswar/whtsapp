# Protocal • Local business pilot

Use this folder independently of the personal WhatsApp app in the repository root. Protocal uses Node.js built-ins and its own database. No customer data or credentials are bundled.

## Start in Windows

1. Extract the entire repository ZIP. Open the **business** folder.
2. Install Node.js 24 LTS if needed. Double-click **Start.cmd** and leave its window open. Alternatively run `node server.cjs` in this folder.
3. Visit [Protocal on this computer](http://127.0.0.1:4180). The default form creates five fictional tickets. Choose a unique password with at least 12 characters. Use **Sign in** with the same email next time, or **Create company** for an empty workspace.
4. Use Ctrl+C in the terminal to stop the server. The original one-page mockup in inbox.html is independent and does not access this database.

## Ten-minute walkthrough

- In **Inbox**, choose Nila Traders. Open **Edit details**, set a follow-up and record consent for this fictional customer. Select a draft language and choose **Draft reply**. Review it and use **Run simulation**. The scheduler runs every 30 seconds while the server is running. Press Refresh to see changes. Resolving a ticket or removing consent cancels outstanding simulations.
- In **Orders**, draft a reminder for Mira Stores. Use **Customers** to find earlier tickets, grouped by phone or, if absent, by name. Matching names can refer to different people.
- In **Team**, invite a different test email. Copy its one-time code and open the local app in a private window on the same PC. Use **Join a team** within 24 hours. The email is a local username with no email verification. Agents handle all company tickets. Managers can also edit routing rules, knowledge and templates and see activity. Owners manage members, delete tickets, configure reporting and run integrations.
- In **Automations**, create a rule for "refund", assign it to the new member, and create a ticket containing that word. The first matching rule wins.
- In **Reports**, filter by activity date and export a CSV. Open it with Excel or import into Google Sheets. Dates use your browser's timezone. Overview counts all tickets. Balances represent recorded amounts due.
- In **Settings**, change the name and branding. Optionally add a time-based authenticator with the displayed key. Store the recovery code in a password manager. Use it with your existing password to reset the authenticator. There is no password reset in this pilot.
- Drafts remain in the open tab until submitted. Reloading loses draft text. A stale edit is rejected instead of silently overwriting another user's work.

## Local assistant

Built-in replies use English, Tamil or Tanglish templates and a latest-request summary. To enable model-generated drafts and summaries, run Ollama locally with an installed model and set RELAY_MODEL to its exact name before starting Protocal. Model requests include the most recent ten messages and the workspace reference. Test with fictional data. Review outputs before using them.

For a local desktop client supporting stdio MCP, generate a reporting key in Settings. Set the command to node, pass the full path to assistant.cjs as its sole argument and set RELAY_REPORT_KEY privately in that client's environment. The relay_summary tool reads only aggregate counts and outstanding INR from the running local server. Revoke the key in Settings. This is separate from the personal app's remote connector.

## Optional provider tests

All connections are off until configured. Use a dedicated empty test workspace. Copy its ID from Settings into RELAY_WORKSPACE in the server environment. Set variables outside source control. For a private .env file, use Node 24 and run `node --env-file=.env server.cjs`. These are server-wide settings for one selected workspace. Restart for changes. Never share keys in chat or screenshots.

For signed callbacks, use an HTTPS reverse proxy forwarding only the required /hooks paths to 127.0.0.1:4180. Preserve raw bytes and signature headers. Set the upstream Host header to 127.0.0.1:4180. Never expose the local UI or /api to the public internet.

| Provider | Server settings | Pilot capability |
| --- | --- | --- |
| Meta Cloud API | META_PHONE_IDS (comma-separated business phone IDs), META_VERIFY_TOKEN, META_APP_SECRET | GET and POST /hooks/meta for verification, inbound text, attachment captions and delivery receipts. Distinct phone IDs keep conversations separate. |
| Owner replies | META_TOKEN, META_VERSION (Graph API version with v prefix), RELAY_ENABLE_SEND=yes | Only enable with a dedicated test number and recipient approval. A separate confirmation sends real text through Meta to an existing inbound chat within 24 hours. Consent is required. STOP blocks sending. Scheduled messages stay simulated. |
| Shopify | SHOPIFY_HOST (exact shop domain), SHOPIFY_SECRET | POST /hooks/shopify for orders/create, orders/paid and orders/updated. INR only. Uses total_outstanding when supplied. Verify balances against the store. |
| Google Sheets | SHEETS_ID and SHEETS_TOKEN (OAuth access token) | Owner confirms each append to columns A–H on the first sheet. Order is ticket ID, customer, order, category, status, amount, due date and assignee. Repeating adds another snapshot. Replace expired tokens manually. |
| Razorpay | RAZORPAY_KEY beginning rzp_test_, RAZORPAY_SECRET, RAZORPAY_PLAN, RAZORPAY_HOOK_SECRET | Test checkout for one configured plan over 12 cycles. POST /hooks/razorpay updates subscription status. The local plan selector is illustrative. No live billing or entitlement enforcement. |

## Storage and release limits

This single-process pilot binds only to 127.0.0.1. Company records use AES-256-GCM in SQLite. Login records contain hashed email identifiers and salted scrypt password hashes. The local key is stored beside the database under .relay-pilot in your home directory, or RELAY_DIR if set. Anyone who controls the OS account can read both. Back up the entire directory securely with the app stopped. Browser sessions expire after eight hours or server restart. For a separate blank pilot use a different RELAY_DIR. Audit history keeps 500 events and webhook deduplication remembers the last 10,000 event keys.

Run `npm test` from business for simulated workflows, HTTP access, tenant isolation, OTP, encrypted restart, rendering logic and mocked providers. For the browser test install the repository root's Puppeteer dependencies, set CHROME_PATH to a local Chrome executable if needed and run `node browser.test.cjs` in business.

Before commercial use, independently verify browser behavior, actual provider accounts, Meta app review and onboarding, message templates, consent and retention, recovery, rate limits, access policies, billing enforcement and backups. This version has no public hosting, self-service platform onboarding, real scheduled sends, automatic payment collection, historical WhatsApp import, media sync, multi-instance coordination or production security audit. Never assume a failed provider response means a message was not delivered.

## Render demo

Deploy the business folder only on Node 24. Set RELAY_PUBLIC_DEMO=yes. Render supplies PORT and RENDER_EXTERNAL_URL. Run node server.cjs and use /healthz for readiness. The public demo disables provider connections, billing, reporting keys and real sends. Only use fictional information. The filesystem is temporary and accounts may disappear on restart. Test with node hosted.test.cjs.

### WhatsApp menu

Choose WhatsApp → Chats for the simulated CRM inbox. WhatsApp → Older chats opens one or more authorized text exports on your device without posting them to the server. Extract ZIPs first. Pick the date order before opening the text. Search by date range, sender or words, star entries and page through matches. Counts include dated system notices. Multi-line entries are supported and unrecognized lines are retained. Use Save original .txt to preserve the exact input. Keep the original files. Clearing history, signing out or reloading removes the in-tab view and stars. The viewer does not reconstruct omitted media, sync a phone or import old chats into the company database.

### Channel demos

Choose Instagram, Gmail or Shopify for a filtered work queue. Inbox combines all channels. Create a test ticket from a channel page and use Edit details for assignments and notes. Record fictional consent before simulating a reply. Use the Archive, Unread and Starred filters to organize work. New simulated inbound messages reopen archived tickets.

Instagram supports sample direct messages, comments and story replies. Gmail supports sender, subject, search and simulated threads. Shopify supports order references, fulfillment stage, balances, tracking numbers and returns. Filtered CSV exports include channel metadata. These features do not connect personal accounts or initiate refunds. The online demo never posts, sends or charges. Gmail and Instagram live authorization and synchronization are not implemented. The existing Shopify webhook is for a separate configured environment.
