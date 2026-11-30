# Greybox | NYC Transit Hub

Greybox helps New York City subway commuters answer three questions: when is my next train, where will it stop, and what service changes could affect my commute?

## Using Greybox

| Page | What you can do |
| --- | --- |
| **Map** | Search for a station, choose a line and direction, and select an upcoming train to see its reported remaining stops and path. Turn on accessibility information to see step-free access and equipment outages. |
| **Saved** | Bookmark a station and direction for quick access, or save an origin and destination to compare scheduled routes. Options include earliest arrival, fewest transfers, and up to two alternatives when available. |
| **Status** | Browse current disruptions and upcoming service changes. Filter by subway line or by saved lines. |
| **Settings** | Manage your account and opt in to browser notifications for line alerts and recurring departure reminders. |

You can browse the map and service status without signing in. Sign in to keep favorites and configure personal reminders.

**Live arrivals and route planning use different data.** The station card shows predictions reported by the MTA. A missing prediction does not establish that a train is cancelled or a station is skipped. On the map, a straight connection between stops may approximate the track. The Saved route planner uses the New York service calendar and scheduled stop times when you generate routes; it does not recalculate travel times from live delays. Check service notices before choosing an itinerary.

## Run locally

Use Node.js **24.x** and npm. From a terminal:

```bash
git clone https://github.com/zDz08/greybox-nyc-transit-hub.git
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

## Production build

From the repository root, build the frontend and install the API dependencies:

```bash
(cd client && npm ci && npx vite build)
npm ci --omit=dev --prefix server
```

Serve `client/dist/` over HTTPS. Set the production environment variables on the API host, include the GTFS files and generated shapes, then start Express with `npm start --prefix server`. The production start command reads the host environment; it does not load the local development env file.

For a Firebase Hosting frontend with a Cloud Run backend, route `/api/**` to Express **before** the single-page fallback to `/index.html`. Set `APP_PUBLIC_URL` to the public frontend origin if enabling push. Verify the deployment by opening `/api/health` on the public frontend domain, then looking up a train and generating a saved route.

## Data sources

Subway schedules, arrival predictions, service alerts, and accessibility information come from the Metropolitan Transportation Authority. Greybox is an independent project and is not an official MTA application.
