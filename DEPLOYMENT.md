# Independent Deployment Guide — THOR_ISO ESH Compliance

This application is a self-contained Node.js 22+ + React/Vite full-stack platform with zero runtime dependency on Google AI Studio. You can export the codebase (download ZIP or push to GitHub) and deploy it independently on any server, container host, or cloud provider.

---

## 1. Prerequisites
- **Node.js 22.18+** (runs `server.ts` natively with `node server.ts` in production)
- **Persistent disk / volume** mounted to `DATA_DIR` (defaults to `./data`, stores `db.json`, uploaded SHE documents, and atomic SHA-256 backups)
- **HTTPS domain** (required for PWA installation on Windows 11, iOS, and Android, and for Google Sign-In)

---

## 2. Export From Google AI Studio
1. Download the project files (or export to your private GitHub repository).
2. Copy `.env.example` to `.env` and fill in:
   - `NODE_ENV=production`
   - `PORT=3000`
   - `DATA_DIR=/var/data` (or your persistent disk path)
   - `APP_URL=https://your-domain.com`
   - `VITE_PUBLIC_APP_URL=https://your-domain.com`
   - `SESSION_SECRET=<64-char random hex>` (`openssl rand -hex 32`)
   - `BANK_ENCRYPTION_KEY=<64-char random hex>` (`openssl rand -hex 32`)
   - `MASTER_OWNER_EMAIL=stephentjotjo@gmail.com`

> Never commit `.env` or `data/` to public Git repositories.

---

## 3. Option A — One-Command Docker / VPS Deployment (Ubuntu, Debian, Cloud VM)
1. Install Docker & Docker Compose on your server.
2. Place the project and your configured `.env` on the server.
3. Start the production service with persistent volume `thor_iso_data`:
   ```bash
   docker compose up -d --build
   ```
4. Verify health:
   ```bash
   curl http://127.0.0.1:3000/api/health
   ```
5. Put **Caddy** or **Nginx** in front of port `3000` for automatic Let's Encrypt HTTPS:
   ```caddyfile
   compliance.yourdomain.com {
       reverse_proxy 127.0.0.1:3000
   }
   ```

---

## 4. Option B — Deploy on Render (Zero Server Maintenance)
`render.yaml` is already included at the project root:
1. Push your repository to a private GitHub repo.
2. In **Render Dashboard** -> **New** -> **Blueprint**, select your repo.
3. Render automatically builds (`npm install && npm run build`), mounts the persistent `/var/data` disk, generates `SESSION_SECRET` and `BANK_ENCRYPTION_KEY`, and boots `NODE_ENV=production node server.ts`.
4. Add your custom domain in Render (HTTPS is provisioned automatically) and set `APP_URL` / `VITE_PUBLIC_APP_URL` to your live URL.

---

## 5. Option C — Direct Node.js 22+ Standalone (Linux or Windows Server)
```bash
npm install
npm run build
NODE_ENV=production PORT=3000 node server.ts
```
On Windows PowerShell:
```powershell
npm install
npm run build
$env:NODE_ENV="production"
$env:PORT="3000"
node server.ts
```
Use **PM2** (`pm2 start "node server.ts" --name thor-iso`) or `systemd` / NSSM so the app restarts automatically on reboot.

---

## 6. Post-Deploy Domain & Firebase Checklist
1. **Google Sign-In / Firestore Sync**: Open **Firebase Console -> Authentication -> Settings -> Authorized domains** and add your new independent domain (e.g. `compliance.yourdomain.com`).
2. **Existing Data Migration**: If migrating existing companies/SHE records from another instance, download a Master Backup archive from the **Master System Console** or copy `data/db.json`, `data/uploads/`, and `data/backups/` into your new server's `DATA_DIR`.
3. **Health Check**: Confirm `GET https://your-domain.com/api/health` returns `{"ok":true,...}`.
