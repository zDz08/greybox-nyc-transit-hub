import { randomUUID } from "node:crypto";
import { getDatabase } from "../../database.js";
import { defaultPreferences, followedRoutes, hash } from "./notificationPolicy.js";

export function notificationError(code, message, status = 400) {
    return Object.assign(new Error(message), { code, status });
}

// Read only supported settings; older preference documents can contain retired fields.
export const preferenceProjection = {
    revision: 1,
    knownAlertKeys: 1,
    ...Object.fromEntries(Object.keys(defaultPreferences()).map((key) => [`settings.${key}`, 1])),
};

// Older browser jobs have no VAPID key; the worker splits them by key before sending.
export function browserJobFilter(publicKey) {
    return {
        channel: "browser",
        $or: [{ pushPublicKey: publicKey }, { pushPublicKey: { $exists: false } }],
    };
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
            subscriptions.createIndex({ uid: 1 }),
            events.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 }),
            events.createIndex({ uid: 1, createdAt: -1 }),
        ]).catch((e) => { indexed = null; throw e; });
        await indexed;
        return { preferences, subscriptions, events, locks, users: db.collection("users") };
    }

    async function state({ uid }, config) {
        const { preferences, subscriptions, events, users } = await collections();
        const [stored, devices, recent, profile] = await Promise.all([
            preferences.findOne({ _id: uid }, { projection: preferenceProjection }),
            subscriptions.find({ uid, publicKey: config.publicKey }, { projection: { _id: 1 } }).toArray(),
            events.find({ uid, state: { $ne: "superseded" }, ...browserJobFilter(config.publicKey) }, { projection: { kind: 1, payload: 1, state: 1, createdAt: 1, sentAt: 1 } }).sort({ createdAt: -1 }).limit(8).toArray(),
            users.findOne({ _id: uid }, { projection: { savedCommutes: 1 } }),
        ]);
        const settings = stored?.settings ?? defaultPreferences();
        return { uid, revision: stored?.revision ?? null, settings,
            alertsWaitingForBaseline: settings.alertsEnabled && stored?.knownAlertKeys === null,
            effectiveRoutes: followedRoutes(settings, profile?.savedCommutes),
            subscriptionIds: devices.map((d) => d._id),
            delivery: { browserConfigured: config.browser, workerEnabled: config.worker, publicKey: config.publicKey },
            recent: recent.map((e) => ({ id: e._id, kind: e.kind, title: e.payload.title, state: e.state, createdAt: e.createdAt, sentAt: e.sentAt ?? null })),
        };
    }

    async function save({ uid }, settings, revision, knownAlertKeys) {
        const { preferences } = await collections();
        const old = await preferences.findOne({ _id: uid }, { projection: { revision: 1 } });
        if ((old?.revision ?? null) !== revision) throw notificationError("SETTINGS_CHANGED", "Settings changed in another tab. Reload them and try again.", 409);
        const doc = { settings, revision: randomUUID(), knownAlertKeys, updatedAt: new Date() };
        try {
            if (old) {
                const result = await preferences.updateOne({ _id: uid, revision }, { $set: doc });
                if (!result.matchedCount) throw notificationError("SETTINGS_CHANGED", "Reload notification settings and try again.", 409);
            } else await preferences.insertOne({ _id: uid, ...doc });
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
    async function rateLimit(uid, now = new Date()) {
        const { locks } = await collections();
        try {
            const result = await locks.findOneAndUpdate({ _id: `test:${uid}:browser`, until: { $lte: now } },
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
