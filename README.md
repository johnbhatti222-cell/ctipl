# ISP CRM

A customer relationship management system for internet service providers. The web interface is hosted on **GitHub Pages**. All data lives in a **Google Sheet** that you own. A **Google Apps Script** web app sits between them and enforces logins, roles and business rules.

No servers to rent and no database to run. It works on desktop and mobile browsers.

## What it does

| Area | Features |
|---|---|
| **Dashboard** | Active subscribers, onboarding pipeline, renewals due, open complaints and SLA breaches, today's jobs, collections and dues, lead follow-ups. Each user sees only what their role allows. |
| **Subscriber onboarding** | Board with five stages: Application → KYC → Feasibility → Installation → Activation. Each step checks what it needs: ID verified, address serviceable, installation job completed, PPPoE username set. Booking installation creates the technician's work order. Activation starts the plan and raises the first invoice, including the installation fee. Applications can be cancelled with a reason. |
| **Subscribers** | Searchable list (name, phone, account, PPPoE user, ONT serial) with filters and CSV export. The 360° page shows contact, service, KYC, complaints, work orders, invoices, payments, equipment and a full activity history. Suspend, reactivate, disconnect and change plan, each with a recorded reason. |
| **Complaints** | Tickets with category, priority, channel and SLA targets per priority. Assignment, status workflow (Open, Assigned, In Progress, On Hold, Resolved, Closed, Reopened), internal notes versus notes shared with the customer, automatic history entries, a resolution required before resolving, customer rating, past-SLA flags, and "send a technician". |
| **Work orders** | Installation, repair, relocation, disconnection, equipment swap and survey jobs. Technicians see only their own jobs and can start and complete them; completion notes are required. Overdue visits are flagged. |
| **Leads** | Sales pipeline (New, Contacted, Site survey, Qualified, Won, Lost) with sources, owners and follow-up dates. A lead converts to an onboarding application in one click and becomes Won automatically on activation. |
| **Billing** | Plans with speed, data limit, validity, tax and installation fee. Invoices, bulk renewal billing, and payments by cash, UPI, card, bank or cheque, applied to the oldest invoices first with any extra kept as advance credit. A paid renewal extends the plan and reactivates a suspended connection. Branded printable invoices and receipts (print or save as PDF). Invoices can be cancelled with a reason. Expired plans are suspended automatically after a grace period. |
| **Network and inventory** | Areas, POPs, OLTs and towers in a hierarchy. Stock of ONTs, routers, cable and splitters, with serial numbers and assignment to subscribers. |
| **Reports** | Subscribers by status, plan, area and connection type, and activations by month. Complaints: volume, resolution time, SLA compliance, ratings and staff performance. Collections by month, method and staff, plus ageing of dues. Lead conversion by source and owner. Date ranges and CSV export. |
| **Users and roles** | Users with their own username and password. Six built-in roles: Super Admin, Operations Manager, Support Agent, Billing Executive, Field Technician and Sales Executive. Custom roles are built from 40+ permissions. "See all versus see own" scoping applies to complaints, jobs and leads. Admins can reset passwords, unlock accounts and disable users. |
| **Branding** | Company name, tagline, logo, brand and highlight colours (the whole interface recolours), invoice details and footer, currency and locale, tax rate, SLA hours, dropdown lists, number prefixes and security policy. Everything is set from the Settings screen, with no code changes. |
| **Security and audit** | Salted, iterated SHA-256 password hashes. Session tokens that expire. Lockout after repeated failed sign-ins. A forced password change on first sign-in. Every check runs on the server. Every change and sign-in is written to an audit log. Each request is all-or-nothing, so a failed request never half-writes. |

## Try it first (demo mode)

With no backend configured, the CRM runs in **demo mode**. The same business logic runs inside your browser with realistic sample data. Nothing is sent anywhere.

```bash
python3 -m http.server 8080 --directory frontend
```

Open <http://localhost:8080>. Sign in as `admin` / `Admin1234`, or as any sample role with password `Demo1234`: `meera` (manager), `arjun` (support), `rohit` (billing), `suresh` (technician) or `kavya` (sales). Use **Reset demo data** on the sign-in page to start over.

## How it fits together

```
 Browser (staff)                 Google (your account)
┌────────────────────┐  HTTPS   ┌──────────────────────────┐    ┌──────────────────┐
│ GitHub Pages       │ ───────▶ │ Apps Script web app      │ ─▶ │ Google Sheet     │
│ frontend/          │  JSON    │ backend/Code.gs  (API)   │    │ one tab per table│
│ HTML + CSS + JS    │ ◀─────── │ backend/Core.gs  (rules) │ ◀─ │ (private to you) │
└────────────────────┘          └──────────────────────────┘    └──────────────────┘
```

* `backend/Core.gs` holds all business rules, permissions and validation. The same file is copied to `frontend/js/crm-core.js` for demo mode. Edit the backend copy, then run `tools/sync-core.sh`. CI fails if the two copies differ.
* `backend/Code.gs` holds the Google Sheets storage adapter, the web endpoint (`doPost`), and admin functions you run from the editor.
* The spreadsheet is never shared. The web app runs as you, so staff never need Google accounts or access to the sheet.

## Set up for real use

### 1. Create the Google Sheet and backend

1. Create a new, empty Google Sheet, for example "ISP CRM Data", in the Google account that will own the data.
2. In the sheet, open **Extensions → Apps Script**.
3. In the Apps Script editor:
   * Rename the default `Code.gs` content: replace it with the contents of [`backend/Code.gs`](backend/Code.gs).
   * Click **+ → Script**, name it `Core`, and paste the contents of [`backend/Core.gs`](backend/Core.gs).
   * Open **Project Settings** (gear icon), tick **Show "appsscript.json" manifest file in editor**, then replace that file with [`backend/appsscript.json`](backend/appsscript.json). Change `timeZone` if you are not in India, for example `Africa/Lagos` or `America/New_York`.
4. Choose the function `setup` in the toolbar and click **Run**. Approve the permissions prompt. Google warns that the app is unverified because it is your own script: choose **Advanced → Go to project**.
   This creates all the tabs, default settings, the built-in roles, and the first admin user: **`admin` / `ChangeMe123`**. You must change the password at first sign-in.
5. Optional: run `loadSampleData` to explore with sample records. It only runs on an empty CRM. Delete the sample rows later, or start a fresh sheet.
6. Run `installDailyTrigger` once. Every night it suspends plans that expired more than the grace period ago and clears old sign-in sessions.

### 2. Deploy the API

1. Click **Deploy → New deployment**, choose the type **Web app**.
2. Set **Execute as: Me** and **Who has access: Anyone**. "Anyone" lets the browser reach the API. Every request except sign-in still needs a valid CRM session.
3. Click **Deploy** and copy the **Web app URL** (it ends in `/exec`).

### 3. Publish the frontend on GitHub Pages

1. Put the URL into [`frontend/js/config.js`](frontend/js/config.js):
   ```js
   window.CRM_CONFIG = { apiUrl: 'https://script.google.com/macros/s/AKfy.../exec' };
   ```
2. Commit and push to the `main` branch.
3. On GitHub, open **Settings → Pages** and set **Source** to **GitHub Actions**. The included workflow runs the tests, then publishes `frontend/`. Your CRM is live at `https://<your-user>.github.io/<repo>/`.
4. Sign in as `admin`, choose a new password, then open **Branding and settings** to set your company name, logo, colours, address, tax ID and currency.
5. Add your plans, areas, roles and users.

To use your own domain (for example `crm.yourisp.com`), add it under **Settings → Pages → Custom domain**.

### Updating the backend later

After changing `Code.gs` or `Core.gs` in Apps Script, open **Deploy → Manage deployments → Edit (pencil) → Version: New version → Deploy**. Editing the existing deployment keeps the same URL, so `config.js` does not change.

## Day-to-day admin

* **Forgot the admin password?** In Apps Script, run `resetAdminPassword`. It resets `admin` to `ChangeMe123` and unlocks the account.
* **Spreadsheet menu:** the sheet gets an **ISP CRM** menu for setup, sample data, maintenance and the admin reset.
* **Backups:** use **File → Version history** in Google Sheets, or **File → Make a copy** on a schedule.
* **Editing the sheet by hand:** possible, but keep the header row intact and avoid editing while staff are working. The `Settings` tab holds the running number counters (`counter.*`).

## Security notes

* The frontend contains no secrets. The Apps Script URL in `config.js` is safe to publish because the API rejects every request without a valid session token.
* Passwords are stored as salted hashes (300 rounds of SHA-256). Sessions expire after the configured hours. Accounts lock after repeated failed attempts.
* Text that looks like a spreadsheet formula is stored as plain text, which prevents formula injection in the sheet.
* Anyone with edit access to the Google Sheet can change data directly, bypassing the CRM. Keep the sheet private to the owner account.
* GitHub Pages sites are public. The sign-in page is visible to anyone with the URL; the data is not.

## Capacity

Google Sheets and Apps Script suit small and medium ISPs: comfortably several thousand subscribers and tens of thousands of invoices and payments. Each request reads the sheets it needs, so a request takes about 1–3 seconds. Apps Script also has daily quotas: see [Google's quota page](https://developers.google.com/apps-script/guides/services/quotas). If you outgrow it, only `backend/Code.gs` (the storage adapter) needs replacing. The business rules in `Core.gs` stay the same.

## Development

```bash
node tools/test-core.js            # business rules (61 checks)
node tools/test-sheets-adapter.js  # Code.gs against a simulated Google Sheets
python3 -m http.server 8765 --directory frontend &
node tools/smoke-test.js           # browser test of every screen and role (needs Playwright)
```

Project layout:

```
backend/   Code.gs (Sheets adapter + API), Core.gs (business rules), appsscript.json
frontend/  index.html, css/app.css, js/ (app shell, API client, UI kit, views/)
tools/     tests and sync-core.sh
.github/   workflow: test, then deploy frontend/ to GitHub Pages
```
