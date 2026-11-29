import { randomBytes, randomUUID } from "node:crypto";
import { getDatabase } from "../../database.js";
import { defaultPreferences, followedRoutes, hash } from "./notificationPolicy.js";

export function notificationError(code, message, status = 400) {
    return Object.assign(new Error(message), { code, status });
}

export function createNotificationStore(database = getDatabase) {
    let indexed;
    async function collections() {
        const db = await database();
        const preferences = db.collection("notification_preferences");
        const subscriptions = db.collection("notification_subscriptions");
        const events = db.collection("notification_events");
        const locks = db.collection("notification_locks");
        indexed ??= Promise.all([
            preferences.createIndex({ unsubscribeHash: 1 }, { sparse: true }),
            subscriptions.createIndex({ uid: 1 }),
            events.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 }),
            events.createIndex({ uid: 1, createdAt: -1 }),
        ]).catch((e) => { indexed = null; throw e; });
        await indexed;
        return { preferences, subscriptions, events, locks, users: db.collection("users") };
    }

    async function state(identity, config) {
        const { preferences, subscriptions, events, users } = await collections();
        let [stored, devices, recent, profile] = await Promise.all([
            preferences.findOne({ _id: identity.uid }),
            subscriptions.find({ uid: identity.uid, publicKey: config.publicKey }, { projection: { _id: 1 } }).toArray(),
            events.find({ uid: identity.uid, state: { $ne: "superseded" }, $or: [{ channel: { $ne: "browser" } }, { pushPublicKey: config.publicKey }, { pushPublicKey: { $exists: false } }] }, { projection: { kind: 1, payload: 1, state: 1, createdAt: 1, sentAt: 1 } }).sort({ createdAt: -1 }).limit(8).toArray(),
            users.findOne({ _id: identity.uid }, { projection: { savedCommutes: 1 } }),
        ]);
        // A refreshed Firebase identity may have a changed/unverified email.
        // Pause the old recipient rather than silently continuing to send to it.
        if (stored?.settings.emailEnabled && (identity.email_verified !== true || stored.email !== identity.email)) {
            const revision = randomUUID();
            const result = await preferences.updateOne({ _id: identity.uid, revision: stored.revision }, {
                $set: { "settings.emailEnabled": false, email: null, revision, updatedAt: new Date() },
            });
            if (result.matchedCount) stored = { ...stored, email: null, revision, settings: { ...stored.settings, emailEnabled: false } };
            else stored = await preferences.findOne({ _id: identity.uid });
        }
        const settings = stored?.settings ?? defaultPreferences();
        return { uid: identity.uid, revision: stored?.revision ?? null, settings,
            alertsWaitingForBaseline: settings.alertsEnabled && stored?.knownAlertKeys === null,
            effectiveRoutes: followedRoutes(settings, profile?.savedCommutes),
            email: identity.email ?? null, emailVerified: identity.email_verified === true,
            subscriptionIds: devices.map((d) => d._id),
            delivery: { browserConfigured: config.browser, emailConfigured: config.email, workerEnabled: config.worker, publicKey: config.publicKey },
            recent: recent.map((e) => ({ id: e._id, kind: e.kind, title: e.payload.title, state: e.state, createdAt: e.createdAt, sentAt: e.sentAt ?? null })),
        };
    }

    async function save(identity, settings, revision, knownAlertKeys) {
        const { preferences } = await collections();
        const old = await preferences.findOne({ _id: identity.uid });
        if ((old?.revision ?? null) !== revision) throw notificationError("SETTINGS_CHANGED", "Settings changed in another tab. Reload them and try again.", 409);
        const token = old?.unsubscribeToken ?? randomBytes(32).toString("base64url");
        const doc = { settings, revision: randomUUID(), email: settings.emailEnabled ? identity.email : null,
            unsubscribeToken: token, unsubscribeHash: hash(token),
            knownAlertKeys, updatedAt: new Date() };
        try {
            if (old) {
                const result = await preferences.updateOne({ _id: identity.uid, revision }, { $set: doc });
                if (!result.matchedCount) throw notificationError("SETTINGS_CHANGED", "Reload notification settings and try again.", 409);
            } else await preferences.insertOne({ _id: identity.uid, ...doc });
        } catch (e) {
            if (e.code === 11000) throw notificationError("SETTINGS_CHANGED", "Reload notification settings and try again.", 409);
            throw e;
        }
    }

    async function subscribe(uid, subscription, publicKey) {
        const { subscriptions } = await collections();
        const id = hash(subscription.endpoint);
        const existing = await subscriptions.findOne({ _id: id });
        if (existing?.uid !== uid && await subscriptions.countDocuments({ uid }) >= 5) throw notificationError("DEVICE_LIMIT", "You can enable up to 5 browsers per account.");
        // An endpoint has one owner, including after switching accounts on a shared browser.
        await subscriptions.updateOne({ _id: id }, { $set: { uid, subscription, publicKey, updatedAt: new Date() } }, { upsert: true });
        return id;
    }
    async function unsubscribe(uid, id) {
        const { subscriptions } = await collections();
        await subscriptions.deleteOne({ _id: id, uid });
    }
    async function rateLimit(uid, channel, now = new Date()) {
        const { locks } = await collections();
        try {
            const result = await locks.findOneAndUpdate({ _id: `test:${uid}:${channel}`, until: { $lte: now } },
                { $set: { until: new Date(+now + 60000) } }, { upsert: true, returnDocument: "after" });
            return Boolean(result);
        } catch (e) { if (e.code === 11000) return false; throw e; }
    }
    async function enqueue(event) {
        const { events } = await collections();
        await events.updateOne({ _id: event._id }, { $setOnInsert: { ...event, state: "pending", attempts: 0, nextAttempt: event.createdAt } }, { upsert: true });
    }
    return { collections, state, save, subscribe, unsubscribe, rateLimit, enqueue };
}

export const notificationStore = createNotificationStore();
