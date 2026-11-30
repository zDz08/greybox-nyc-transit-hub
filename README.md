# Greybox | NYC Transit Hub

[Open Greybox](https://greybox-7ob0.onrender.com/)

Greybox helps NYC subway riders check when their train will arrive, see which stops it will serve, and find service changes that affect their trip. Open the map or browse service alerts as a guest. Sign in to save commutes and set reminders.

## Using Greybox

| Page | What you can do |
| --- | --- |
| **Map** | Search for a station or tap its dot. Pick a line and direction, then select an arriving train to see its reported remaining stops and path. Turn on accessibility information to check step-free access and elevator or escalator outages. |
| **Saved** | Bookmark a station and direction, or save an origin and destination. Compare scheduled journeys by earliest arrival or fewest transfers, with up to two alternatives when available. |
| **Status** | Browse current disruptions and upcoming service changes. Filter by line or use the lines from your saved station directions. |
| **Settings** | Manage your account, follow lines for service alerts, and choose the days and time for a recurring departure reminder. Reminder times use New York time. |

On phones, tap **Greybox** at the bottom left to return to the map. Station dots have larger touch targets. If two targets overlap, tapping selects the nearest eligible dot. On the first visit, **Loading subway lines…** appears while the route layer is being drawn. Slow or failed route requests retry automatically.

**Reading the map and planner.** Station cards use MTA arrival predictions. A missing prediction alone cannot tell you whether a train is cancelled or will skip a stop. The map may draw a straight segment where the track geometry is unavailable. The Saved planner uses the New York service calendar and scheduled stop times, so check **Status** for disruptions before choosing a journey.

## Mobile notifications

| Device | How to enable notifications |
| --- | --- |
| **iPhone or iPad with iOS/iPadOS 16.4 or later** | Open Greybox, choose **Share → Add to Home Screen**, and enable **Open as Web App** if offered. Launch Greybox from that icon and sign in. |
| **Android with Chrome** | Open Greybox in a regular Chrome tab and sign in. You can also install Greybox from the Chrome menu. If you previously blocked notifications, allow them for Greybox in Chrome’s site settings. |

1. Open **Settings → Commute reminders → Enable this browser** and allow notifications on this device.
2. Choose the subway lines to follow or set a departure time and days. Select **Save preferences**.
3. Select **Send test notification**, then **Check browser receipt** to confirm delivery to this browser.

Reminders appear as system notifications. Tapping a service alert opens **Status** and highlights the matching MTA bulletin. If it has expired, Greybox tells you it has left the feed. A departure reminder opens **Saved**, and a test notification opens **Settings**.

## Run locally

Use Node.js **24.x** and npm. From a terminal:

```bash
git clone --branch deploy/render-greybox https://github.com/zDz08/greybox-nyc-transit-hub.git
cd greybox-nyc-transit-hub
npm ci --prefix server
npm ci --prefix client
cp server/.env.example server/.env
```

**Install the timetable data before starting the API.** Download the subway static GTFS feed from the [MTA developer resources](https://www.mta.info/developers). Extract the following files directly into `server/data/gtfs/`: `calendar.txt`, `calendar_dates.txt`, `routes.txt`, `shapes.txt`, `stop_times.txt`, `stops.txt`, `transfers.txt`, and `trips.txt`. Use files from the same release, with a calendar covering the dates you want to query. This directory is not included in Git. Build matching map shapes from the repository root:

```bash
node server/scripts/buildRouteShapes.js
```

Run these commands from the repository root in **separate terminals**:

| Terminal | Command |
| --- | --- |
| Express API | `npm run dev --prefix server` |
| React frontend | `npm run dev --prefix client` |

Open the URL printed by Vite (normally <http://localhost:5173>). To check that Express is running, open <http://localhost:3000/api/health>. Firebase and MongoDB are optional for browsing the map.

### Accounts, favorites, and reminders

1. Enable Email/Password authentication for a Firebase web app. Copy [client/.env.example](client/.env.example) to `client/.env` and fill in its four Firebase web configuration values.
2. In `server/.env`, set `FIREBASE_PROJECT_ID` to the same project ID. Set `MONGODB_URI` and `MONGODB_DB_NAME` to a MongoDB database accessible to the API. Leave the Firebase emulator variables unset when using cloud authentication.
3. Restart both servers and sign in under **Settings**. For optional browser push, follow the [reminder setup and verification guide](docs/notifications.md). Reminders are off by default and require a running backend worker.

Keep database credentials, service account keys, and VAPID private keys out of Git and out of the frontend bundle.

## Render deployment

The release runs as one Render web service from the `deploy/render-greybox` branch. Express serves the built React app and the API from the same domain. The deployment configuration is in [render.yaml](render.yaml).

1. Create a Render Blueprint from the release branch. Enter the Firebase web app’s four `VITE_FIREBASE_*` values, the matching `FIREBASE_PROJECT_ID`, the MongoDB URI and database name, and the VAPID keys and contact listed in the Blueprint. Keep the same VAPID key pair across deployments.
2. Add the service’s outbound IP ranges (**Render → Connect → Outbound**) to the MongoDB Atlas project’s **IP Access List** so users can load their saved commutes and notification preferences.
3. Deploy the Blueprint. The [build script](scripts/render-build.sh) builds the frontend, installs the server dependencies, downloads the MTA subway timetable, and generates matching route shapes. Render starts Express with the public service URL configured for Web Push.

After deployment, check the [health endpoint](https://greybox-7ob0.onrender.com/api/health), open a station on the map, then sign in and load **Saved** to verify the database connection. On the free Render instance, the first visit after inactivity can take longer. Scheduled reminders may be missed while the service is asleep.

## Data sources

Station locations come from NY Open Data. Subway schedules, arrival predictions, service alerts, and elevator and escalator information come from the Metropolitan Transportation Authority. Greybox is an independent project and is not an official MTA application.
