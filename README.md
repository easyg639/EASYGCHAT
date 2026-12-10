# EasyChat

EasyChat is a self-hosted chat app built with Node.js, Express, Socket.IO, and SQLite. It supports open registration, persistent login, community and private conversations, message history, replies, reactions, secure-by-default file downloads, search, presence, and an administrator console.

## Requirements

- Node.js 20 or newer (tested with Node.js 24)
- npm
- Windows, macOS, or Linux

## Install and run

Open PowerShell in this project folder:

```powershell
Copy-Item .env.example .env
notepad .env
npm.cmd install
npm.cmd start
```

Set `SESSION_SECRET` in `.env` to a unique random value of at least 32 characters before using the app beyond a local test. Generate a value with:

```powershell
node -e "console.log(require('node:crypto').randomBytes(48).toString('hex'))"
```

Paste it into `.env`. Keep `.env` private; it is excluded from Git. The development `.env` created for this workspace is already ignored and contains a generated secret. The server listens on `0.0.0.0:3000` by default. Visit <http://localhost:3000>, then register an account.

For development with automatic Node restart, use `npm.cmd run dev`.

## Make an administrator

Registration is open and new accounts are ordinary members. To create or promote an administrator, stop the server, set all three values in `.env`, then restart:

```dotenv
ADMIN_USERNAME=siteadmin
ADMIN_EMAIL=admin@example.com
ADMIN_PASSWORD=a-unique-password-at-least-16-characters
```

Choose a strong, unique password and do not share these values. At startup, EasyChat creates the account if it does not exist, or promotes the matching username/email account. Remove `ADMIN_PASSWORD` from `.env` after the initial bootstrap; the saved password hash remains in SQLite. An administrator sees the gear icon in the chat and can view statistics, block/unblock members, and delete messages. The server independently checks the admin role for every moderation endpoint.

## Local Wi-Fi access (Windows)

1. Connect the host laptop and member devices to the same trusted Wi-Fi network. In Windows **Settings → Network & internet → Wi-Fi → your network**, set the network profile to **Private** only when you trust that network.
2. Find the laptop's IPv4 address by running:

   ```powershell
   ipconfig
   ```

   Under the active Wi-Fi adapter, use the `IPv4 Address` (often like `192.168.1.25`). Do not use `127.0.0.1`.
3. Keep EasyChat running, then have members visit `http://YOUR-LAPTOP-IP:3000` from their devices on that Wi-Fi.
4. If Windows Firewall prompts, allow Node.js only on **Private networks**. If it does not prompt, create a narrow inbound rule from an elevated PowerShell window:

   ```powershell
   New-NetFirewallRule -DisplayName "EasyChat (private Wi-Fi)" -Direction Inbound -Action Allow -Protocol TCP -LocalPort 3000 -Profile Private -RemoteAddress LocalSubnet
   ```

   This opens only TCP port 3000 to devices on the local subnet, not the public internet. Remove it when no longer needed:

   ```powershell
   Remove-NetFirewallRule -DisplayName "EasyChat (private Wi-Fi)"
   ```

Do not create a router port-forward for port 3000. Guest Wi-Fi and some managed networks isolate connected devices; use a trusted network where client-to-client traffic is allowed. A laptop sleep, shutdown, IP change, or server stop interrupts access.

## HTTPS and internet hosting

For reliable public access, deploy to a Node.js host with persistent disk storage and HTTPS. Configure the platform to run `npm start`; provide `NODE_ENV=production`, `SESSION_SECRET` (unique random 48-byte secret), and a persistent `DATABASE_FILE`/`UPLOAD_DIR`. Set `HOST=0.0.0.0` and the platform's `PORT`. The SQLite database and uploads must be on persistent storage, not an ephemeral deploy directory. Back up the database and uploads together.

If you specifically need to host from the laptop, prefer a reputable HTTPS tunnel (for example a Cloudflare Tunnel) rather than forwarding ports on the home router. Point the tunnel at the EasyChat origin on port 3000, publish only the chat hostname, and keep the router and Windows Firewall closed to unsolicited internet connections. Use `NODE_ENV=production`; set `TRUST_PROXY=1` only when there is exactly one trusted reverse proxy/tunnel in front of the app. If your proxy chain has a different fixed length, set that exact hop count. Never trust arbitrary forwarded headers from direct clients. Use a strong tunnel/account configuration and keep the laptop patched and awake. For access limited to people you choose, a private VPN such as Tailscale is safer than publishing a public site.

Production mode marks the session cookie `Secure`, so it must be reached through HTTPS. The app does not terminate TLS itself. Restrict public inbound traffic to the HTTPS proxy/tunnel; never expose SQLite files, upload storage, SSH, or other laptop services. Set secrets in the hosting provider's secret/environment settings, not in source control. Add a backup and restore plan before real use.

## Project layout

```text
EasyChat/
├── server.js                Express, session and Socket.IO server
├── database.js              SQLite schema and message serialization
├── routes/
│   ├── auth.js               Registration, login, members and session API
│   ├── messages.js           History, search, uploads and protected downloads
│   └── admin.js              Admin-only moderation API
├── middleware/
│   └── auth.js               Account and administrator authorization
├── public/
│   ├── index.html            Chat interface
│   ├── login.html
│   ├── register.html
│   ├── admin.html
│   ├── style.css
│   ├── app.js
│   ├── auth.js
│   └── admin.js
├── data/                     Created at runtime; database, sessions and uploads
├── .env                      Local secrets/configuration; ignored by Git
└── package.json
```

Uploaded content is deliberately stored outside the static web root in `data/uploads`; each download requires an authenticated user who is a participant in that conversation. Images and selected document types are accepted up to 8 MB.

## Included security measures and limitations

- bcrypt password hashing, unique case-insensitive usernames/emails, open registration, and persistent SQLite-backed sessions.
- HttpOnly, SameSite session cookies; Secure cookies in production; CSRF tokens for state-changing HTTP requests; same-origin checks for browser Socket.IO connections.
- Login/registration throttling, request-size limits, output escaping via DOM text nodes, Helmet headers/CSP, server-side validation, and role checks on every admin action.
- Blocking an account revokes its saved sessions and disconnects its live sockets.
- Uploaded files are size- and MIME-type-restricted, saved under random names outside the public directory, and served only after conversation membership checks. Never upload sensitive files; a file's supplied MIME type is not a full malware scan.
- SQLite is suitable for a small self-hosted group. Use a managed database and a dedicated storage/backup design as traffic or availability requirements grow.

Run the JavaScript syntax check with:

```powershell
npm.cmd run check
```
