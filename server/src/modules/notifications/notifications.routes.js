import { Router, urlencoded } from "express";
import { randomUUID } from "node:crypto";
import { requireAuth } from "../auth/requireAuth.js";
import { getServiceAlerts } from "../transit/serviceAlerts.service.js";
import { alertKey, followedRoutes, hash, matchingAlerts, parsePreferences, parseSubscription } from "./notificationPolicy.js";
import { deliveryConfig } from "./notificationDelivery.js";
import { notificationError, notificationStore } from "./notificationStore.js";

export function createNotificationRouter({ store = notificationStore, authorize = requireAuth, getAlerts = getServiceAlerts, config = deliveryConfig() } = {}) {
    const router = Router();
    router.use((req, res, next) => {
        res.set({ "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" });
        next();
    });
    const wrap = (fn) => async (req, res) => {
        try { await fn(req, res); }
        catch (e) {
            res.status(e.status || 503).json({ error: { code: e.status ? e.code : "NOTIFICATIONS_UNAVAILABLE", message: e.status ? e.message : "Notification settings are temporarily unavailable. Try again." } });
        }
    };
    const tokenHash = (req) => typeof req.query.token === "string" && /^[\w-]{43}$/.test(req.query.token) ? hash(req.query.token) : null;
    const unsubscribePage = (text, form = "") => `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Greybox email reminders</title><body style="background:#10161d;color:#e6edf5;font:16px system-ui;max-width:520px;margin:10vh auto;padding:24px"><h1>Greybox email reminders</h1><p>${text}</p>${form}</body></html>`;
    router.get("/unsubscribe", wrap(async (req, res) => {
        res.set("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'");
        const token = tokenHash(req);
        const { preferences } = await store.collections();
        if (!token || !await preferences.findOne({ unsubscribeHash: token })) return res.status(400).type("html").send(unsubscribePage("This unsubscribe link is invalid."));
        // GET never changes preferences: email link scanners must not unsubscribe a user.
        res.type("html").send(unsubscribePage("Turn off all email alerts and departure reminders? Browser notifications will stay unchanged.", `<form method="post"><button type="submit" name="confirm" value="yes">Turn off email reminders</button></form>`));
    }));
    router.post("/unsubscribe", urlencoded({ extended: false, limit: "2kb" }), wrap(async (req, res) => {
        const token = tokenHash(req);
        const { preferences } = await store.collections();
        if (!token || (req.body?.confirm !== "yes" && req.body?.["List-Unsubscribe"] !== "One-Click")) return res.status(400).type("html").send(unsubscribePage("Use the confirmation button in your unsubscribe link."));
        const result = await preferences.updateOne({ unsubscribeHash: token }, { $set: { "settings.emailEnabled": false, email: null, revision: randomUUID(), updatedAt: new Date() } });
        res.status(result.matchedCount ? 200 : 400).type("html").send(unsubscribePage(result.matchedCount ? "Email reminders are off. You can enable them again in Greybox Settings." : "This unsubscribe link is invalid."));
    }));

    router.use(authorize);
    router.get("/", wrap(async (req, res) => res.json({ data: await store.state(req.auth, config) })));
    router.put("/", wrap(async (req, res) => {
        const settings = parsePreferences(req.body);
        if (!settings || !(req.body.revision === null || typeof req.body.revision === "string" && req.body.revision.length <= 100)) throw notificationError("INVALID_SETTINGS", "Choose valid reminder settings, days, and a departure time.");
        if (settings.emailEnabled && (!req.auth.email || req.auth.email_verified !== true)) throw notificationError("EMAIL_NOT_VERIFIED", "Verify your account email before enabling email reminders.");
        if (settings.emailEnabled && !config.email) throw notificationError("EMAIL_NOT_CONFIGURED", "The team has not connected an email sender yet.", 503);
        const current = await store.state(req.auth, config);
        if (settings.browserEnabled && (!config.browser || !current.subscriptionIds.length)) throw notificationError("BROWSER_NOT_CONNECTED", "Enable this browser before saving browser reminders.");
        let known = [];
        if (settings.alertsEnabled && (settings.browserEnabled || settings.emailEnabled)) {
            // Delivery settings and timed reminders must remain usable during an
            // MTA outage. The worker takes a baseline once fresh data returns.
            known = null;
            try {
                const feed = await getAlerts();
                if (!feed.meta.stale) {
                    const { users } = await store.collections();
                    const user = await users.findOne({ _id: req.auth.uid });
                    known = matchingAlerts(feed.data.alerts, followedRoutes(settings, user?.savedCommutes)).map(alertKey);
                }
            } catch { /* Keep the baseline pending; never replay stale alerts. */ }
        }
        await store.save(req.auth, settings, req.body.revision, known);
        res.json({ data: await store.state(req.auth, config) });
    }));
    router.post("/subscriptions", wrap(async (req, res) => {
        if (!config.browser) throw notificationError("PUSH_NOT_CONFIGURED", "Browser delivery has not been configured by the team yet.", 503);
        if (req.body?.applicationServerKey != null && req.body.applicationServerKey !== config.publicKey) throw notificationError("PUSH_CONFIGURATION_CHANGED", "Browser notification configuration changed. Connect this browser again.", 409);
        const subscription = parseSubscription(req.body);
        if (!subscription) throw notificationError("INVALID_SUBSCRIPTION", "A valid browser push subscription is required.");
        const id = await store.subscribe(req.auth.uid, subscription, config.publicKey);
        res.status(201).json({ data: { id } });
    }));
    router.delete("/subscriptions/:id", wrap(async (req, res) => {
        if (!/^[a-f0-9]{64}$/.test(req.params.id)) throw notificationError("INVALID_SUBSCRIPTION", "Invalid browser subscription.");
        await store.unsubscribe(req.auth.uid, req.params.id);
        res.status(204).end();
    }));
    router.post("/test", wrap(async (req, res) => {
        const channel = req.body?.channel;
        if (!["browser", "email"].includes(channel)) throw notificationError("INVALID_CHANNEL", "Choose browser or email.");
        if (!config.worker || !config[channel]) throw notificationError("DELIVERY_NOT_READY", "This delivery channel is not running yet.", 503);
        const current = await store.state(req.auth, config);
        if (!current.settings[`${channel}Enabled`]) throw notificationError("CHANNEL_DISABLED", "Save and enable this channel first.");
        if (channel === "email" && !current.emailVerified) throw notificationError("EMAIL_NOT_VERIFIED", "Verify your account email first.");
        if (channel === "browser" && !current.subscriptionIds.includes(req.body.subscriptionId)) throw notificationError("BROWSER_NOT_CONNECTED", "Enable this browser first.");
        if (!await store.rateLimit(req.auth.uid, channel)) throw notificationError("TEST_RATE_LIMIT", "Wait one minute before sending another test.", 429);
        const now = new Date();
        const id = `test:${randomUUID()}`;
        await store.enqueue({ _id: id, uid: req.auth.uid, revision: current.revision, channel, ...(channel === "browser" ? { pushPublicKey: config.publicKey } : {}), kind: "test", subscriptionId: channel === "browser" ? req.body.subscriptionId : null,
            payload: { title: "Greybox test notification", body: "Your reminder channel is connected. This is a test, not an MTA service alert.", kind: "test", uid: req.auth.uid, tag: id },
            createdAt: now, expiresAt: new Date(+now + 5 * 60000) });
        res.status(202).json({ data: { id, message: "Test queued. Delivery usually takes less than a minute." } });
    }));
    return router;
}

export default createNotificationRouter();
