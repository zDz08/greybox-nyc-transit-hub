# Commute reminders

This feature adds Web Push and SMTP email without changing transit feeds, route planning, or the existing saved-commute schema. Preferences, browser subscriptions, delivery jobs, and worker leases use separate MongoDB collections.

## What users can do

In Settings → Commute reminders:

- Connect this browser, then save preferences. Browser permission is requested only from the Enable button.
- Enable email to the verified Firebase account email. Arbitrary recipient addresses are not accepted. Send verification email and Check verification use Firebase, independently of SMTP.
- Follow lines from saved station directions and/or select additional lines. Origin–destination pairs do not identify a fixed itinerary, so select their lines explicitly.
- Receive new or updated **current** MTA line alerts. Opening the channel initially takes a baseline instead of replaying existing alerts. Alerts are line-wide, not guaranteed relevant to the user's particular direction.
- Set a departure time, reminder name, and days. Times use `America/New_York`, including daylight saving changes. This is a recurring scheduled nudge; it does not calculate a catchable train or a walking-time recommendation.
- Send a test to the connected browser or verified email, inspect recent delivery status, disconnect a browser, or turn channels off. Test sends are limited to once per channel per minute per account.
- Turn off email using a confirmation link in each email. GET is read-only so mail scanners do not change preferences; confirmed POST and RFC 8058 one-click POST disable email.

## Server setup

1. Pull the feature after approval and run `npm ci --prefix server`. Continue using the team's existing Firebase project and `greybox_transit` MongoDB database. No service account key is needed by the current reminder endpoints.
2. Put private settings in the ignored `server/.env`; never put SMTP credentials, VAPID private keys, push endpoints, or `.env` files in Git or the client bundle.
3. Run `node server/scripts/setupPush.js http://localhost:5173` once (use your actual frontend origin). It generates persistent VAPID keys in `server/.env` without printing them. Set `VAPID_SUBJECT` to a real `mailto:` contact or HTTPS contact URL before deployment. Reuse the same keys across restarts and replicas; changing keys requires reconnecting browsers.
4. Set `APP_PUBLIC_URL` to the actual frontend origin. The same origin's `/api` must reach the backend (Vite already proxies `/api` locally). Deploy with HTTPS. Localhost HTTP is supported for development.
5. To enable email, configure `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASS`, and `SMTP_FROM`. Port 465 normally uses `SMTP_SECURE=true`; port 587 uses STARTTLS with `SMTP_SECURE=false`. Production STARTTLS is required, and certificate verification stays enabled. Use credentials supplied by the sender provider, not a user's Firebase password. Authenticate the sender domain as required by your provider.
6. Set `NOTIFICATIONS_ENABLED=true`, then restart the backend and keep it running. It polls every 30 seconds. A sleeping laptop or a scaled-to-zero server cannot deliver reminders reliably; use an always-on backend for a group demo or deployment. Missing SMTP is shown as “Sender not connected”; it is never presented as working email delivery.
7. In Settings connect/enable the desired channel, save, and send a test. Verify inbox delivery, browser/OS notification settings, unsubscribe, sign-out, and multiple devices. SMTP acceptance and browser push-service acceptance do not guarantee inbox placement or that the OS visibly displays a notification.

### Updating a team using the same MongoDB database

- Stop all old notification workers before upgrading, pull the latest main on every participating backend, then restart them. Older workers can delete browser subscriptions created with another developer's VAPID key; upgrading only one computer cannot prevent an old process from doing that.
- Different developer keys can coexist after this update. Each browser job is routed to a worker with the matching key; another worker neither sends nor cancels that job or deletes its device. A matching worker must remain running to deliver it. Production replicas should continue to share their deployment's persistent key pair.
- If a previous worker already deleted a connection, choose Enable this browser once and save preferences. Keep existing private keys; do not regenerate them as a reconnection step.
- The settings screen checks browser permission, its current subscription/key, and the backend record together. It refreshes every 20 seconds while visible, on returning to the page, and before a browser test. Failed requests refresh the displayed connection; unsaved preference edits are preserved. Checks never prompt for permission or reconnect an account automatically.

## Delivery behavior and limits

- Firebase ID tokens protect preferences, subscriptions, tests, and delivery history. The destination email comes from a verified token. Browser endpoints accept only known browser-vendor HTTPS services; requests cannot target arbitrary private URLs.
- A browser endpoint has one account owner. Sign-out disconnects the current browser; a service-worker owner check also suppresses notifications from a previous account on a shared device. Email reminders continue after sign-out until disabled or unsubscribed.
- Durable jobs deduplicate alert changes and one departure reminder per New York calendar date/channel, including the repeated autumn DST hour. The spring-forward nonexistent hour is skipped.
- Jobs retry transient failures up to four attempts, prune expired push subscriptions (404/410), and skip stale MTA data. A departure is picked up in its scheduled minute or the following minute while the worker is running; late jobs expire rather than sending yesterday's reminder. Resolved/replaced alerts are not delivered later.
- Stale or unavailable MTA alerts do not prevent saving notification settings, sending tests, or delivering departure reminders. Alert delivery waits for the first fresh feed to establish its baseline, then sends later changes without replaying existing alerts.
- A “Sent” job confirms acceptance by the delivery service, not that a banner was visible. “Check browser receipt” reads this browser's latest receipt for the signed-in account, recorded only after its service worker receives the push and `showNotification()` succeeds. OS permissions, Focus mode, and notification suppression during screen sharing can still hide banners. Receipts stay in this browser and are not uploaded to the server.
- Open Greybox tabs also show a dismissible in-page notification when the service worker actually receives a push for their signed-in account. Clicking Send test or queueing a job never generates this toast by itself. This is separate from the OS banner and does not replace background Web Push delivery.
- Successful devices are recorded individually so retries don't resend to them. As with SMTP and Web Push generally, a process crash after provider acceptance but before the database acknowledgement can still produce a duplicate. Delivery is best-effort, not exactly-once.
- Preferences changed or disabled after queueing invalidate old pending jobs. Notification history expires after 30 days. No location tracking, external analytics, or automated real-user sends are enabled by default.
- The worker uses a renewable MongoDB lease to coordinate API replicas. This implementation processes up to 1,000 enabled accounts and 50 queued channel deliveries per poll; it is intended for this team project, not a high-volume notification platform.
- Browser support varies. Web Push requires a supported secure context; some mobile browsers require installing the web app, and OS/browser policies can suppress delivery. Closing only a tab is supported by Web Push; closing the browser entirely is browser/OS dependent.

## Verification

```sh
npm run test:notifications --prefix server
npm run test:planner --prefix server
```

The notification suite creates and destroys its own local MongoDB instance and local SMTP inbox. It does not use `server/.env`, Atlas, real Firebase accounts, external inboxes, or real push subscriptions. The first run of mongodb-memory-server may download an official MongoDB binary; set `MONGOMS_SYSTEM_BINARY` to an installed compatible `mongod` to use a local binary instead.

Tests cover validation/SSRF restrictions, verified email, account isolation, concurrent preference updates, first-enable alert baselines, deduplication across worker restarts, time zones/DST, delivery retries, unsubscribe, expired devices, SMTP output, Web Push encryption, and service-worker account isolation. Existing account integration tests still use the local Auth emulator as documented in README.
