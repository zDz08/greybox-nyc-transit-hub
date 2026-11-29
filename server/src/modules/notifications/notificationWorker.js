import { randomUUID } from "node:crypto";
import { getServiceAlerts } from "../transit/serviceAlerts.service.js";
import { alertKey, alertPayload, departureOccurrence, departurePayload, followedRoutes, hash, matchingAlerts } from "./notificationPolicy.js";
import { createDelivery, deliveryConfig } from "./notificationDelivery.js";
import { notificationStore } from "./notificationStore.js";

const deliveryId = (account, target, key, daily = false) => hash([account._id, ...(!daily ? [account.revision] : []), target.channel, ...(target.pushPublicKey ? [target.pushPublicKey] : []), key].join(":"));

export function createNotificationWorker({ store = notificationStore, getAlerts = getServiceAlerts, config = deliveryConfig(), delivery = createDelivery(), now = () => new Date() } = {}) {
    const owner = randomUUID();
    let active;
    let timer;
    let stopped = false;

    async function work() {
        const { preferences, users, events, subscriptions, locks } = await store.collections();
        const time = now();
        try {
            await locks.updateOne({ _id: "worker", $or: [{ until: { $lte: time } }, { owner }] },
                { $set: { owner, until: new Date(+time + 90000) } }, { upsert: true });
        } catch (e) { if (e.code === 11000) return; throw e; }
        let leaseLost = false;
        const heartbeat = setInterval(() => {
            void locks.updateOne({ _id: "worker", owner }, { $set: { until: new Date(+now() + 90000) } })
                .then((result) => { if (!result.matchedCount) leaseLost = true; }).catch(() => { leaseLost = true; });
        }, 20000);
        heartbeat.unref?.();
        try {
            const accounts = await preferences.find({ $or: [{ "settings.browserEnabled": true }, { "settings.emailEnabled": true }] }).limit(1000).toArray();
            let feed;
            if (accounts.some((p) => p.settings.alertsEnabled)) {
                try { feed = await getAlerts(); } catch { /* Timed reminders can still run without MTA. */ }
            }
            const liveAlerts = feed && !feed.meta.stale ? feed.data.alerts : null;
            const liveKeys = liveAlerts ? new Set(liveAlerts.filter((a) => a.status === "current").map(alertKey)) : null;
            for (const account of accounts) {
                if (stopped || leaseLost) break;
                const uid = account._id;
                // Queue every connected key before advancing the shared alert baseline.
                // Delivery is restricted to a worker holding that job's VAPID key.
                const keys = account.settings.browserEnabled ? await subscriptions.distinct("publicKey", { uid }) : [];
                const targets = [...keys.filter((key) => typeof key === "string" && key).map((pushPublicKey) => ({ channel: "browser", pushPublicKey })), ...(account.settings.emailEnabled ? [{ channel: "email" }] : [])];
                if (!targets.length) continue;
                async function queue(key, kind, payload, lifetimeMs, daily = false) {
                    const alreadySent = daily && await events.findOne({ _id: hash(`${uid}:browser:${key}`), state: "sent" });
                    for (const target of targets) {
                        if (alreadySent && target.channel === "browser") continue;
                        const id = deliveryId(account, target, key, daily);
                        await store.enqueue({ _id: id, uid, revision: account.revision, ...target, kind, payload: { ...payload, tag: id },
                            createdAt: time, deadline: new Date(+time + lifetimeMs), expiresAt: new Date(+time + 30 * 86400000) });
                    }
                }
                if (account.settings.alertsEnabled && liveAlerts) {
                    const profile = await users.findOne({ _id: uid }, { projection: { savedCommutes: 1 } });
                    const relevant = matchingAlerts(liveAlerts, followedRoutes(account.settings, profile?.savedCommutes));
                    const known = new Set(account.knownAlertKeys ?? []);
                    if (account.knownAlertKeys !== null) {
                        for (const alert of relevant) {
                            const key = alertKey(alert);
                            if (!known.has(key)) await queue(`alert:${key}`, "alert", alertPayload(alert, uid), 10 * 60000);
                        }
                    }
                    await preferences.updateOne({ _id: uid, revision: account.revision }, { $set: { knownAlertKeys: relevant.map(alertKey) } });
                }
                const occurrence = departureOccurrence(account.settings.departure, time);
                // Daily keys intentionally exclude the settings revision: editing a preference
                // during the departure minute must not create another reminder that same day.
                if (occurrence) {
                    await queue(`departure:${occurrence}`, "departure", departurePayload(account.settings, uid), 2 * 60000, true);
                }
            }

            // Claim durable jobs so a restart or an additional API process does not re-send them.
            for (let count = 0; count < 50 && !stopped && !leaseLost; count++) {
                const at = now();
                const destinations = [...(config.browser ? [{ channel: "browser", pushPublicKey: config.publicKey }, { channel: "browser", pushPublicKey: { $exists: false } }] : []), ...(config.email ? [{ channel: "email" }] : [])];
                if (!destinations.length) break;
                const job = await events.findOneAndUpdate({ $and: [{ $or: [
                    { state: { $in: ["pending", "retrying"] }, nextAttempt: { $lte: at } },
                    { state: "sending", leaseUntil: { $lte: at } },
                ] }, { $or: destinations }] }, { $set: { state: "sending", leaseUntil: new Date(+at + 120000) }, $inc: { attempts: 1 } }, { sort: { createdAt: 1 }, returnDocument: "after" });
                if (!job) break;
                const account = await preferences.findOne({ _id: job.uid });
                if (!account || account.revision !== job.revision || !account.settings[`${job.channel}Enabled`] || !config[job.channel] || +(job.deadline ?? job.expiresAt) < +at) {
                    await events.updateOne({ _id: job._id }, { $set: { state: "cancelled" } });
                    continue;
                }
                try {
                    // Preserve queued jobs from older versions by splitting them
                    // into key-specific jobs instead of deleting other browsers.
                    if (job.channel === "browser" && !job.pushPublicKey) {
                        const oldKeys = await subscriptions.distinct("publicKey", { uid: job.uid, ...(job.subscriptionId ? { _id: job.subscriptionId } : {}) });
                        const occurrence = job.kind === "departure" ? departureOccurrence(account.settings.departure, job.createdAt) : null;
                        for (const pushPublicKey of oldKeys.filter((key) => typeof key === "string" && key)) {
                            const target = { channel: "browser", pushPublicKey };
                            const id = job.kind === "alert" && job.payload.fingerprint ? deliveryId(account, target, `alert:${job.payload.fingerprint}`) : occurrence ? deliveryId(account, target, `departure:${occurrence}`, true) : hash(`${job._id}:${pushPublicKey}`);
                            await store.enqueue({ _id: id, uid: job.uid, revision: job.revision, ...target, kind: job.kind, subscriptionId: job.subscriptionId,
                                payload: { ...job.payload, tag: id }, createdAt: job.createdAt, deadline: job.deadline, expiresAt: job.expiresAt, deliveredDevices: job.deliveredDevices ?? [] });
                        }
                        await events.updateOne({ _id: job._id }, { $set: { state: "superseded" } });
                        continue;
                    }
                    if (job.kind === "alert") {
                        if (!liveKeys) throw new Error("ALERT_FEED_UNAVAILABLE");
                        if (!liveKeys.has(job.payload.fingerprint)) {
                            await events.updateOne({ _id: job._id }, { $set: { state: "cancelled" } });
                            continue;
                        }
                    }
                    if (job.channel === "email") {
                        if (!account.email) throw new Error("VERIFIED_EMAIL_REQUIRED");
                        await delivery.email(account.email, job.payload, account.unsubscribeToken, job._id);
                    } else {
                        const devices = await subscriptions.find({ uid: job.uid, publicKey: config.publicKey, ...(job.subscriptionId ? { _id: job.subscriptionId } : {}) }).toArray();
                        let delivered = job.deliveredDevices ?? [];
                        let failed = false;
                        for (const device of devices) {
                            if (delivered.includes(device._id)) continue;
                            try {
                                await delivery.push(device.subscription, job.payload);
                                delivered.push(device._id);
                                await events.updateOne({ _id: job._id }, { $addToSet: { deliveredDevices: device._id } });
                            } catch (e) {
                                if ([404, 410].includes(e.statusCode)) await subscriptions.deleteOne({ _id: device._id, uid: job.uid, publicKey: device.publicKey, updatedAt: device.updatedAt });
                                else failed = true;
                            }
                        }
                        if (failed) throw new Error("PUSH_DELIVERY_FAILED");
                        if (!delivered.length) {
                            await events.updateOne({ _id: job._id }, { $set: { state: "cancelled" } });
                            continue;
                        }
                    }
                    await events.updateOne({ _id: job._id }, { $set: { state: "sent", sentAt: now() } });
                } catch {
                    await events.updateOne({ _id: job._id }, { $set: {
                        state: job.attempts >= 4 ? "failed" : "retrying",
                        nextAttempt: new Date(+now() + Math.min(180000, 15000 * 2 ** job.attempts)),
                    } });
                }
            }
        } finally {
            clearInterval(heartbeat);
            await locks.updateOne({ _id: "worker", owner }, { $set: { until: new Date(0) } });
        }
    }
    function tick() {
        if (stopped || active) return active ?? Promise.resolve();
        active = work().finally(() => { active = null; });
        return active;
    }
    return {
        tick,
        start() {
            if (!config.worker || timer) return;
            const run = () => void tick().catch(() => console.error("Notification worker unavailable; retrying on the next poll."));
            run();
            timer = setInterval(run, 30000);
            timer.unref?.();
        },
        async stop() { stopped = true; clearInterval(timer); await active; delivery.close?.(); },
    };
}
