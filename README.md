# Manuscript Tracker

A small static web app to track manuscripts submitted as corresponding author or co-author: a dashboard with KPIs and charts, a filterable and sortable inventory, add/edit/delete, CSV and JSON export, and JSON import.

It has no backend. It runs entirely in the browser and is hosted free on GitHub Pages.

## Files

| Path | Purpose |
|---|---|
| `index.html` | Page layout (dashboard, inventory, edit dialog) |
| `css/style.css` | Styling (navy house colours, Times New Roman) |
| `js/app.js` | All logic: loading, rendering, charts, editing, import and export |
| `data/manuscripts.json` | The shared record set the site loads |
| `.github/workflows/pages.yml` | Publishes the site to GitHub Pages on every push to `main` |

## Put it online (GitHub Pages)

1. Push this repository to GitHub, branch `main`.
2. In the repository, go to **Settings → Pages → Build and deployment → Source** and choose **GitHub Actions**.
3. Push any change, or run the **Deploy to GitHub Pages** workflow from the Actions tab.
4. The site appears at `https://<your-username>.github.io/<repository-name>/`.

## Run it locally

Browsers block `fetch` on `file://` URLs, so serve the folder:

```bash
cd Manuscript-Tracker
python -m http.server 8000
```

Then open http://localhost:8000.

## How data is stored

- The **shared copy** is `data/manuscripts.json` in the repository.
- Edits you make in the browser are saved to that browser's local storage. They are private to that browser and device.
- To make edits permanent and visible on every device:
  1. Click **Export JSON** on the Inventory tab.
  2. Replace `data/manuscripts.json` with the downloaded file.
  3. Commit and push. GitHub Pages redeploys within a minute or two.
- **Reset to repo data** discards the local browser copy and reloads the repository file.

## Record fields

`no`, `role` (Corresponding / Co-author / Confirm role), `journal`, `title`, `manuscriptId`, `submitted`, `latestEvent`, `eventDate` (YYYY-MM-DD), `status`, `nextAction`, `priority` (Urgent / High / Normal), `threads` (Gmail thread IDs), `needsAction` (true or false).

Statuses are listed in `js/app.js` (`STATUSES`). Add or rename values there if your workflow changes.

## Adding records from new mail

The site does not read Gmail. Add records through the **+ Add manuscript** form, or edit `data/manuscripts.json` directly and commit it.
