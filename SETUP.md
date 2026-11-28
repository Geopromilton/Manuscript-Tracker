# Setup: automatic mail sync and saving from the dashboard

The site has two modes that share one data file, `data/manuscripts.json`.

- **Automatic:** a scheduled GitHub Action reads journal mail every 6 hours and commits the changes.
- **Manual:** edits made in the dashboard are saved to GitHub with a personal access token.

Do the steps once, in this order.

## 1. Publish the site (GitHub Pages)

1. Repository **Settings → Pages → Build and deployment → Source**: choose **GitHub Actions**.
2. Once the first deploy finishes, the site is at `https://<owner>.github.io/<repo>/`.

## 2. Create Gmail API credentials (for the automatic sync)

1. Open https://console.cloud.google.com and create a project, for example "Manuscript Tracker".
2. **APIs & Services → Library**: enable **Gmail API**.
3. **APIs & Services → OAuth consent screen**:
   - User type: **External**. Add your own Gmail address under **Test users**.
   - Scopes: add `https://www.googleapis.com/auth/gmail.readonly`. The sync only reads mail.
   - Click **Publish app** (move it to *In production*). Google shows an "unverified app" warning when you sign in, which is expected for a personal tool. This matters: apps left in *Testing* issue refresh tokens that expire after 7 days, and the sync would then stop.
4. **APIs & Services → Credentials → Create credentials → OAuth client ID**:
   - Application type: **Web application**.
   - Authorised redirect URI: `https://developers.google.com/oauthplayground`
   - Copy the **Client ID** and **Client secret**.
5. Get a refresh token:
   - Open https://developers.google.com/oauthplayground.
   - Click the gear icon, tick **Use your own OAuth credentials**, and paste the Client ID and secret.
   - In Step 1, paste `https://www.googleapis.com/auth/gmail.readonly` and authorise with your Gmail account.
   - In Step 2, click **Exchange authorization code for tokens** and copy the **Refresh token**.

## 3. Add the secrets to the repository

Repository **Settings → Secrets and variables → Actions → New repository secret**. Add three secrets:

| Name | Value |
|---|---|
| `GMAIL_CLIENT_ID` | the OAuth client ID |
| `GMAIL_CLIENT_SECRET` | the OAuth client secret |
| `GMAIL_REFRESH_TOKEN` | the refresh token from step 2.5 |

The sync runs every 6 hours. To run it now, open the **Actions** tab, choose **Sync journal mail**, and click **Run workflow**. The run summary lists what was added, updated and left unmatched.

## 4. Create a token so the dashboard can save

1. GitHub → **Settings → Developer settings → Personal access tokens → Fine-grained tokens → Generate new token**.
2. Resource owner: you. Repository access: **Only select repositories** → this repository.
3. Permissions: **Contents → Read and write**. Nothing else.
4. Expiry: 90 days is a reasonable choice. Set a reminder to renew it.
5. In the dashboard, open **Settings**, paste the token, and save. It is stored only in that browser.

Then the dashboard's **Save to GitHub** button commits your edits. Your edits are applied to the latest file, so automatic updates are not overwritten.

## How the two modes fit together

- The sync changes only status, latest event and event date, and only when the mail is newer than the stored date.
- It never changes next action, priority or the needs-action flag. It sets needs-action to on when a status changes, so you see it.
- Mail with a manuscript ID that matches no record creates a new record flagged for review, with role "Confirm role".
- Mail with no ID and no known thread is listed in the run summary and not guessed at.

## Privacy

`data/manuscripts.json` holds manuscript titles, IDs and mail thread IDs. On a **public** repository, anyone can read that file, and GitHub Pages publishes it. If the titles should stay private, make the repository **private**. GitHub Pages on a private repository needs a paid GitHub plan.

## Tests

Run the sync logic tests locally with:

```bash
python -m unittest tests/test_sync_mail.py
```

The sync workflow runs the same tests before it touches any data.
