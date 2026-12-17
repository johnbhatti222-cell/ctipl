# Running the CRM for several companies

One Apps Script backend and one GitHub site serve every company. Each company has:

- its own Google Sheet, which holds its staff, roles, subscribers, complaints and billing;
- its own logo, colours and name on its sign-in page and inside the CRM;
- its own link: `https://<your-site>/?c=<company code>`.

You manage the companies from the **owner console**: `https://<your-site>/frontend/owner.html`.

## Upgrading an existing installation

1. In Apps Script, replace `Code.gs` and `Core.gs` with the new versions, and add a third file, `Tenancy.gs`.
2. Run `setup` once. It creates three tabs in your main sheet (`_Companies`, `_Owners`, `_OwnerSessions`)
   and the owner account: username `owner`, password `ChangeMe123`. You choose a new password at first sign-in.
3. Run `installDailyTrigger` once, so maintenance and the cache cover every company.
4. Deploy: **Deploy → Manage deployments → Edit → Version: New version → Deploy**. The URL does not change.
5. Upload the new frontend files to GitHub.

Your existing data becomes the **main** company, with code `main`. Its staff keep using the old link
and their usernames and passwords.

## Adding a company

1. Open the owner console and choose **Add company**.
2. Enter the name, a short code (for example `skyline`), a temporary password for their admin,
   their colours and logo, and optional limits.
3. The CRM creates a new Google Sheet in your Drive named "<company> — CRM".
4. Send the company's administrator their link (`…/?c=skyline`), the username `admin` and the temporary password.
   They add their own staff under **Users** and can change their branding under **Branding and settings**.

## What the owner can do

| Task | Where |
| --- | --- |
| Limit active users and subscribers | Edit plan and details. 0 means no limit. Disabled users, cancelled and disconnected subscribers do not count. |
| Set an end date | Access until. After it, staff cannot sign in; their data is kept. |
| Suspend or reactivate | Company drawer. Suspended staff see a message on the sign-in page. |
| Manage a company's users, roles and branding | **Open their CRM**: opens it in a new tab with full rights. Changes are recorded in that company's audit log as `platform.owner`. |
| Unlock or reset a company admin | Reset admin password. |
| Pick up hand edits made in a company's sheet | Refresh data from the sheet. |

If you lose the owner password, run `resetOwnerPassword` in Apps Script: it sets it back to `ChangeMe123`.

## Notes

- Company sheets are created in the Google account that deployed the script. Do not rename their tabs.
  You can move or rename the files themselves in Drive.
- Writes from all companies share one Apps Script lock, so two saves at the same moment run one after the other.
  For a few dozen companies of normal size this is not noticeable.
- Google Sheets and Apps Script have daily quotas per Google account. When you have many large companies,
  give the busiest ones their own copy of the backend (a separate script and sheet), with the same frontend and a different `apiUrl`.
