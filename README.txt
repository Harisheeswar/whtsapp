WhatsApp Web & Bulk Messaging Tool | Windows, Node.js 22 LTS or Docker

1. Quick Local Start
- Open PowerShell inside this inner WhatsAppHelper folder and run:
  node server.js
- Open http://127.0.0.1:38761/ in your browser.
- Link your phone via QR code (WhatsApp > Linked devices > Link a device) or "Link with phone number instead".

2. Included Features
- Full WhatsApp Web interface inside your browser/website:
  - Direct & Group chats, Unread/Archived/Pinned/Muted filters, and global or in-chat message search
  - Live real-time messaging & delivery ticks:
    - 1 gray tick = sent to server
    - 2 gray ticks = delivered to recipient device
    - 2 blue ticks = read/played by recipient, plus Message Info with exact read timestamps
  - Reply/quote, emoji reactions, edit, delete (for me / for everyone), star, forward
  - Media & attachments (images, videos, audio/voice notes, documents), polls, locations, contact cards
  - Start new chats by phone number or create groups
- Bulk Messaging Studio:
  - Add recipients from existing chats, pasted numbers, or uploaded CSV files
  - Validate WhatsApp registration before sending
  - Personalize messages with {{name}}, {{phone}}, and CSV column variables, plus optional attachments
  - Configurable randomized delays and batch pauses, pause/resume/cancel controls
  - Live per-recipient delivery & blue-tick read status table + CSV report export

3. Deploying Live from GitHub (Render / Railway / Fly.io / VPS)
Note: GitHub Pages only serves static files and cannot run Node.js + Chromium. Push this folder to GitHub, then deploy it as a Docker / Node service:
- .gitignore automatically excludes node_modules/, .wwebjs_cache/, and local profile data.
- Dockerfile includes Node 22 + Chromium and binds to 0.0.0.0:$PORT.
- render.yaml is preconfigured for Render (with a persistent /data disk so WhatsApp stays logged in across restarts).
- IMPORTANT: Set the APP_PASSWORD environment variable on your host! When APP_PASSWORD is set, the app displays a password unlock screen before anyone can access WhatsApp or the API.
- To embed in your main website, first add that site's address to "embedOrigins" in config.json, then use:
  <iframe src="https://YOUR-LIVE-DOMAIN/?embed=1" style="width:100%;height:720px;border:0;"></iframe>

4. Security & Responsible Use
- Protect %LOCALAPPDATA%\PersonalWA\profile, DATA_DIR, and your APP_PASSWORD. Never share them or commit .env / session folders to GitHub.
- Unofficial WhatsApp Web automation can trigger account rate limits or restrictions if used aggressively; keep randomized delays enabled for bulk sends.
