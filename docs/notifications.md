# Commute reminders

This feature uses Web Push without changing transit feeds, route planning, or the existing saved-commute schema. Preferences, browser subscriptions, delivery jobs, and worker leases use separate MongoDB collections.

## What users can do

In Settings → Commute reminders:

- Connect this browser, then save preferences. Browser permission is requested only from the Enable button.
- Follow lines from saved station directions and/or select additional lines. Origin–destination pairs do not identify a fixed itinerary, so select their lines explicitly.
- Receive new or updated **current** MTA line alerts. Enabling alerts initially takes a baseline instead of replaying existing alerts. Alerts are line-wide, not guaranteed relevant to the user's particular direction.
- Set a departure time, reminder name, and days. Times use `America/New_York`, including daylight saving changes. This is a recurring scheduled nudge; it does not calculate a catchable train or a walking-time recommendation.
- Send a test to the connected browser, inspect recent delivery status, disconnect a browser, or turn browser reminders off. Each account can send one test per minute.

## Server setup

1. Install the server dependencies with `npm ci --prefix server`. Continue using the team's existing Firebase project and `greybox_transit` MongoDB database. No service account key is needed by the current reminder endpoints.
2. Put private settings in the ignored `server/.env`; never put VAPID private keys, push endpoints, or `.env` files in Git or the client bundle.
3. Run `node server/scripts/setupPush.js http://localhost:5173` once (use your actual frontend origin). It generates persistent VAPID keys in `server/.env` without printing them. Set `VAPID_SUBJECT` to a real `mailto:` contact or HTTPS contact URL before deployment. Reuse the same keys across restarts and replicas; changing keys requires reconnecting browsers.
4. Set `APP_PUBLIC_URL` to the actual frontend origin. The same origin's `/api` must reach the backend (Vite already proxies `/api` locally). Deploy with HTTPS. Localhost HTTP is supported for development.
5. Set `NOTIFICATIONS_ENABLED=true`, then restart the backend and keep it running. It polls every 30 seconds. A sleeping laptop or a scaled-to-zero server cannot deliver reminders reliably; use an always-on backend for a group demo or deployment.
6. In Settings, enable this browser, save preferences, and send a test. Use **Check browser receipt** to distinguish push-service acceptance from delivery to this browser. If no banner appears, also check browser and OS notification settings.

### Updating a team using the same MongoDB database

- Stop all old notification workers before upgrading, pull the latest main on every participating backend, then restart them. Older workers can delete browser subscriptions created with another developer's VAPID key; upgrading only one computer cannot prevent an old process from doing that.
- Different developer keys can coexist after this update. Each browser job is routed to a worker with the matching key; another worker neither sends nor cancels that job or deletes its device. A matching worker must remain running to deliver it. Production replicas should continue to share their deployment's persistent key pair.
- If a previous worker already deleted a connection, choose Enable this browser once and save preferences. Keep existing private keys; do not regenerate them as a reconnection step.
- The settings screen checks browser permission, its current subscription/key, and the backend record together. It refreshes every 20 seconds while visible, on returning to the page, and before a browser test. Failed requests refresh the displayed connection; unsaved preference edits are preserved. Checks never prompt for permission or reconnect an account automatically.

### Existing installations: optional data cleanup

Upgrade **all** backends that share this database and stop any old workers first. Browser subscriptions, VAPID keys, saved preferences and queued browser jobs continue to work without migration. Accounts that only enabled email stay opted out of browser delivery. Old email jobs are ignored and omitted from history; their existing TTL still applies. Unused `SMTP_*` entries can be removed from the server environment. Keep `VAPID_SUBJECT` even if it is a `mailto:` contact.

To remove historical recipients, unsubscribe tokens, jobs and test locks as well, run the following in **mongosh**, in the application's database, after the upgrade. These operations are optional and safe to repeat; they touch only notification data and preserve browser job IDs, alert baselines, preference revisions, and account profiles.

```javascript
db.notification_preferences.updateMany({}, {
    $unset: { "settings.emailEnabled": "", email: "", unsubscribeToken: "", unsubscribeHash: "" }
});
if (db.getCollectionNames().includes("notification_preferences") &&
    db.notification_preferences.getIndexes().some(index => index.name === "unsubscribeHash_1")) {
    db.notification_preferences.dropIndex("unsubscribeHash_1");
}
db.notification_events.deleteMany({ channel: "email" });
db.notification_locks.deleteMany({ _id: /^test:.*:email$/ });
```

## Delivery behavior and limits

- Firebase ID tokens protect preferences, subscriptions, tests, and delivery history. Browser endpoints accept only known browser-vendor HTTPS services; requests cannot target arbitrary private URLs.
- A browser endpoint has one account owner. Sign-out disconnects the current browser; a service-worker owner check also suppresses notifications from a previous account on a shared device.
- Durable jobs deduplicate alert changes and one departure reminder per browser on each New York calendar date, including the repeated autumn DST hour. The spring-forward nonexistent hour is skipped.
- Jobs retry transient failures up to four attempts, prune expired push subscriptions (404/410), and skip stale MTA data. A departure is picked up in its scheduled minute or the following minute while the worker is running; late jobs expire rather than sending yesterday's reminder. Resolved/replaced alerts are not delivered later.
- Stale or unavailable MTA alerts do not prevent saving notification settings, sending tests, or delivering departure reminders. Alert delivery waits for the first fresh feed to establish its baseline, then sends later changes without replaying existing alerts.
- A “Sent” job confirms acceptance by the delivery service, not that a banner was visible. “Check browser receipt” reads this browser's latest receipt for the signed-in account, recorded only after its service worker receives the push and `showNotification()` succeeds. OS permissions, Focus mode, and notification suppression during screen sharing can still hide banners. Receipts stay in this browser and are not uploaded to the server.
- Open Greybox tabs also show a dismissible in-page notification when the service worker actually receives a push for their signed-in account. Clicking Send test or queueing a job never generates this toast by itself. This is separate from the OS banner and does not replace background Web Push delivery.
- Successful devices are recorded individually so retries don't resend to them. A process crash after provider acceptance but before the database acknowledgement can still produce a duplicate. Delivery is best-effort, not exactly-once.
- Preferences changed or disabled after queueing invalidate old pending jobs. Notification history expires after 30 days. No location tracking, external analytics, or automated real-user sends are enabled by default.
- The worker uses a renewable MongoDB lease to coordinate API replicas. This implementation processes up to 1,000 enabled accounts and 50 queued browser deliveries per poll; it is intended for this team project, not a high-volume notification platform.
- Browser support varies. Web Push requires a supported secure context; some mobile browsers require installing the web app, and OS/browser policies can suppress delivery. Closing only a tab is supported by Web Push; closing the browser entirely is browser/OS dependent.

## Verification

```sh
npm run test:notifications --prefix server
npm run test:planner --prefix server
```

The notification suite creates and destroys its own local MongoDB instance. It does not use `server/.env`, Atlas, real Firebase accounts, or real push subscriptions. The first run of mongodb-memory-server may download an official MongoDB binary; set `MONGOMS_SYSTEM_BINARY` to an installed compatible `mongod` to use a local binary instead.

Tests cover subscription validation, account and VAPID-key isolation, simultaneous updates, upgrades from older preferences and queued jobs, alert baselines, deduplication, scheduling across DST, retries, expired devices, Web Push encryption, and service-worker receipts. Existing account integration tests use the local Auth emulator as documented in the README.
