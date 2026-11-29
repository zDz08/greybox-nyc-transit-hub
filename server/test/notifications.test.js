import assert from "node:assert/strict";
import { once } from "node:events";
import { createECDH, randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import vm from "node:vm";
import { after, before, test } from "node:test";
import express from "express";
import { MongoClient } from "mongodb";
import { MongoMemoryServer } from "mongodb-memory-server";
import { SMTPServer } from "smtp-server";
import * as webPush from "web-push";
import { alertKey, defaultPreferences, departureOccurrence, followedRoutes, hash, parsePreferences, parseSubscription } from "../src/modules/notifications/notificationPolicy.js";
import { createNotificationStore } from "../src/modules/notifications/notificationStore.js";
import { createNotificationRouter } from "../src/modules/notifications/notifications.routes.js";
import { createNotificationWorker } from "../src/modules/notifications/notificationWorker.js";
import { createDelivery } from "../src/modules/notifications/notificationDelivery.js";

const vapid = webPush.generateVAPIDKeys();
const config = { browser: true, email: true, worker: true, publicKey: vapid.publicKey, publicUrl: "http://localhost:5173" };
const subscription = (suffix = "device") => {
    const key = createECDH("prime256v1"); key.generateKeys();
    return { endpoint: `https://fcm.googleapis.com/fcm/send/${suffix}`, keys: { p256dh: key.getPublicKey().toString("base64url"), auth: randomBytes(16).toString("base64url") } };
};
const owner = { uid: "owner", email: "owner@example.test", email_verified: true };
const other = { uid: "other", email: "other@example.test", email_verified: true };
const alert = (id, route = "N", title = "Delays", status = "current") => ({ id, title, description: "MTA test fixture", type: "Delays", routeIds: [route], activePeriods: [{ start: 1, end: null }], status });
let mongo, client, db;
before(async () => {
    mongo = await MongoMemoryServer.create({ instance: { ip: "127.0.0.1" } });
    client = new MongoClient(mongo.getUri()); await client.connect(); db = client.db("notification_test");
});
after(async () => { await client?.close(); await mongo?.stop(); });
async function freshStore() { await db.dropDatabase(); return createNotificationStore(async () => db); }

async function api(store, options = {}) {
    const app = express(); app.use(express.json());
    const authorize = (req, res, next) => {
        const id = req.get("Authorization")?.slice(7);
        if (!["owner", "other", "unverified"].includes(id)) return res.sendStatus(401);
        req.auth = id === "other" ? other : { ...owner, email_verified: id !== "unverified" }; next();
    };
    app.use("/api/notifications", createNotificationRouter({ store, config, authorize, getAlerts: async () => ({ data: { alerts: [alert("baseline")] }, meta: { stale: false } }), ...options }));
    const server = app.listen(0, "127.0.0.1"); await once(server, "listening");
    return { server, async request(method, path = "", identity = "owner", body) {
        const res = await fetch(`http://127.0.0.1:${server.address().port}/api/notifications${path}`, { method,
            headers: { Authorization: `Bearer ${identity}`, "Content-Type": "application/json" }, body: body == null ? undefined : JSON.stringify(body) });
        return { status: res.status, body: res.status === 204 ? null : res.headers.get("content-type")?.includes("json") ? await res.json() : await res.text() };
    } };
}
const close = (server) => new Promise((resolve) => server.close(resolve));

test("two developers sharing MongoDB preserve connections and route tests, alerts and departures to the matching worker", async () => {
    const store = await freshStore(), configB = { ...config, publicKey: webPush.generateVAPIDKeys().publicKey, email: false };
    const deviceA = subscription("developer-a"), deviceB = subscription("developer-b");
    const idA = await store.subscribe(owner.uid, deviceA, config.publicKey), idB = await store.subscribe(owner.uid, deviceB, configB.publicKey);
    await store.save(owner, { ...defaultPreferences(), browserEnabled: true, routeIds: ["N"], departure: { ...defaultPreferences().departure, enabled: true } }, null, []);
    assert.deepEqual((await store.state(owner, config)).subscriptionIds, [idA]);
    assert.deepEqual((await store.state(owner, configB)).subscriptionIds, [idB]);
    const backendA = await api(store), backendB = await api(store, { config: configB });
    const sentA = [], sentB = []; let feed = [alert("new-on-both")];
    const common = { store, now: () => new Date("2026-11-30T13:00:00Z"), getAlerts: async () => ({ data: { alerts: feed }, meta: { stale: false } }) };
    const workerA = createNotificationWorker({ ...common, config, delivery: { push: async (s, p) => { assert.equal(s.endpoint, deviceA.endpoint); sentA.push(p.kind); } } });
    const workerB = createNotificationWorker({ ...common, config: configB, delivery: { push: async (s, p) => { assert.equal(s.endpoint, deviceB.endpoint); sentB.push(p.kind); } } });
    try {
        const rejected = await backendA.request("POST", "/test", "owner", { channel: "browser", subscriptionId: idB });
        assert.equal(rejected.status, 400);
        assert.equal((await backendB.request("POST", "/subscriptions", "owner", { ...deviceB, applicationServerKey: config.publicKey })).status, 409);
        assert.equal((await backendB.request("POST", "/test", "owner", { channel: "browser", subscriptionId: idB })).status, 202);
        // Use a fixed historical time for the scheduled fixtures, but make the API's
        // freshly queued test eligible for that same clock.
        const { events, subscriptions } = await store.collections();
        await events.updateMany({ kind: "test" }, { $set: { createdAt: common.now(), nextAttempt: common.now(), expiresAt: new Date(+common.now() + 300000) } });
        await workerA.tick();
        assert.deepEqual(sentA.sort(), ["alert", "departure"]);
        const testJob = await events.findOne({ kind: "test" });
        assert.equal(testJob.state, "pending"); assert.equal(testJob.attempts, 0);
        assert.equal(await subscriptions.countDocuments({ uid: owner.uid }), 2);
        await workerB.tick(); assert.deepEqual(sentB.sort(), ["alert", "departure", "test"]);
        await workerA.tick(); await workerB.tick();
        assert.equal(sentA.length, 2); assert.equal(sentB.length, 3);
        feed = [...feed, alert("second-update")];
        await workerB.tick(); await workerA.tick();
        assert.equal(sentA.length, 3); assert.equal(sentB.length, 4);
        assert.equal(await subscriptions.countDocuments({ uid: owner.uid }), 2);
    } finally { await workerA.stop(); await workerB.stop(); await close(backendA.server); await close(backendB.server); }
});

test("queued legacy browser jobs migrate across keys without duplicating a departure", async () => {
    const store = await freshStore(), configB = { ...config, publicKey: webPush.generateVAPIDKeys().publicKey };
    const time = new Date("2026-11-30T13:00:00Z");
    await store.subscribe(owner.uid, subscription("old-a"), config.publicKey); await store.subscribe(owner.uid, subscription("old-b"), configB.publicKey);
    await store.save(owner, { ...defaultPreferences(), browserEnabled: true, alertsEnabled: false, departure: { ...defaultPreferences().departure, enabled: true } }, null, []);
    const { preferences, events } = await store.collections(), account = await preferences.findOne({ _id: owner.uid });
    await store.enqueue({ _id: hash(`${owner.uid}:browser:departure:2026-11-30:08:00`), uid: owner.uid, revision: account.revision, channel: "browser", kind: "departure", payload: { uid: owner.uid, kind: "departure", title: "Legacy departure" }, createdAt: time, deadline: new Date(+time + 120000), expiresAt: new Date(+time + 86400000) });
    const sent = [];
    const options = { store, now: () => time, delivery: { push: async (s) => sent.push(s.endpoint) } };
    const first = createNotificationWorker({ ...options, config }), second = createNotificationWorker({ ...options, config: configB });
    try {
        await first.tick(); await second.tick(); await first.tick();
        assert.equal(sent.length, 2); assert.equal(new Set(sent).size, 2);
        assert.equal(await events.countDocuments({ state: "superseded" }), 1);
        assert.equal((await store.state(owner, config)).recent.length, 1);
    } finally { await first.stop(); await second.stop(); }
});

test("an expired delivery cannot delete a browser reconnected under a new key while sending", async () => {
    const store = await freshStore(), device = subscription("reconnected"), keyB = webPush.generateVAPIDKeys().publicKey;
    const id = await store.subscribe(owner.uid, device, config.publicKey);
    await store.save(owner, { ...defaultPreferences(), browserEnabled: true, alertsEnabled: false, departure: { ...defaultPreferences().departure, enabled: true } }, null, []);
    const worker = createNotificationWorker({ store, config, now: () => new Date("2026-11-30T13:00:00Z"), delivery: { push: async () => { await store.subscribe(owner.uid, device, keyB); throw { statusCode: 410 }; } } });
    try {
        await worker.tick();
        assert.equal((await (await store.collections()).subscriptions.findOne({ _id: id })).publicKey, keyB);
    } finally { await worker.stop(); }
});

test("stale or unavailable MTA feeds do not block browser setup or test notifications", async () => {
    for (const getAlerts of [async () => ({ data: { alerts: [alert("old")] }, meta: { stale: true } }), async () => { throw new Error("MTA unavailable"); }]) {
        const store = await freshStore(); const { server, request } = await api(store, { getAlerts });
        try {
            const device = (await request("POST", "/subscriptions", "owner", subscription())).body.data.id;
            const saved = await request("PUT", "", "owner", { ...defaultPreferences(), browserEnabled: true, routeIds: ["N"], revision: null });
            assert.equal(saved.status, 200);
            assert.equal(saved.body.data.alertsWaitingForBaseline, true);
            assert.equal((await request("POST", "/test", "owner", { channel: "browser", subscriptionId: device })).status, 202);
        } finally { await close(server); }
    }
});

test("pending baseline allows tests and departures without replaying old alerts after recovery", async () => {
    const store = await freshStore(); const time = new Date("2026-11-30T13:00:00Z");
    await store.subscribe(owner.uid, subscription(), vapid.publicKey);
    const settings = { ...defaultPreferences(), browserEnabled: true, routeIds: ["N"], departure: { ...defaultPreferences().departure, enabled: true } };
    await store.save(owner, settings, null, null);
    const { preferences } = await store.collections();
    const account = await preferences.findOne({ _id: owner.uid });
    await store.enqueue({ _id: "test-pending-baseline", uid: owner.uid, revision: account.revision, channel: "browser", kind: "test", payload: { uid: owner.uid, kind: "test", title: "Test" }, createdAt: time, deadline: new Date(+time + 60000), expiresAt: new Date(+time + 86400000) });
    let stale = true; let feed = [alert("old")]; const sent = [];
    const worker = createNotificationWorker({ store, config, now: () => time, getAlerts: async () => ({ data: { alerts: feed }, meta: { stale } }), delivery: { push: async (s, p) => sent.push(p) } });
    try {
        await worker.tick(); assert.deepEqual(sent.map((p) => p.kind).sort(), ["departure", "test"]);
        assert.equal((await store.state(owner, config)).alertsWaitingForBaseline, true);
        stale = false; await worker.tick(); assert.equal(sent.length, 2);
        assert.equal((await store.state(owner, config)).alertsWaitingForBaseline, false);
        feed = [...feed, alert("new")]; await worker.tick(); assert.equal(sent.length, 3); assert.equal(sent[2].kind, "alert");
    } finally { await worker.stop(); }
});

test("validates settings and subscriptions; blocks arbitrary/private outbound destinations", () => {
    const defaults = defaultPreferences();
    assert.deepEqual(parsePreferences(defaults), defaults);
    assert.equal(parsePreferences({ ...defaults, emailEnabled: "true" }), null);
    assert.equal(parsePreferences({ ...defaults, routeIds: ["UNKNOWN"] }), null);
    assert.equal(parsePreferences({ ...defaults, departure: { ...defaults.departure, time: "25:01" } }), null);
    assert.equal(parsePreferences({ ...defaults, departure: { ...defaults.departure, days: [] } }), null);
    const valid = subscription(); assert.deepEqual(parseSubscription(valid), valid);
    for (const endpoint of ["https://127.0.0.1/private", "https://fcm.googleapis.com.evil.test/x", "https://fcm.googleapis.com:444/x", "http://fcm.googleapis.com/x", "https://user:pass@fcm.googleapis.com/x"]) assert.equal(parseSubscription({ ...valid, endpoint }), null);
    assert.equal(parseSubscription({ ...valid, keys: { auth: "short", p256dh: valid.keys.p256dh } }), null);
});

test("derives watched lines without pretending a station pair is a fixed itinerary", () => {
    assert.deepEqual(followedRoutes({ ...defaultPreferences(), routeIds: ["R"] }, [{ routeId: "N" }, { legs: [{ routeId: "A" }] }, { origin: { id: "R16" }, destination: { id: "127" } }]), ["A", "N", "R"]);
    assert.deepEqual(followedRoutes({ ...defaultPreferences(), followSavedLines: false }, [{ routeId: "N" }]), []);
});

test("reminders preserve accessibility-tagged saved commutes and unrelated profile fields", async () => {
    const store = await freshStore();
    const { users } = await store.collections();
    const profile = { _id: owner.uid, email: owner.email, displayName: "Existing teammate profile", savedCommutes: [
        { id: "pair-R16:R20", origin: { id: "R16", name: "Times Sq" }, destination: { id: "R20", name: "23 St" }, accessibilityMode: true },
        { id: "R16:N:R16N", stationId: "R16", routeId: "N", stopId: "R16N", accessibilityMode: true },
    ] };
    await users.insertOne(profile);
    await store.save(owner, { ...defaultPreferences(), routeIds: ["R"] }, null, []);
    const state = await store.state(owner, config);
    assert.deepEqual(state.effectiveRoutes, ["N", "R"]);
    assert.deepEqual(await users.findOne({ _id: owner.uid }), profile);
});

test("departure scheduling uses New York time, weekdays, jitter tolerance and DST", () => {
    const schedule = { ...defaultPreferences().departure, enabled: true };
    assert.equal(departureOccurrence(schedule, new Date("2026-11-30T13:00:00Z")), "2026-11-30:08:00");
    assert.equal(departureOccurrence(schedule, new Date("2026-11-30T13:01:30Z")), "2026-11-30:08:00");
    assert.equal(departureOccurrence(schedule, new Date("2026-11-30T13:02:00Z")), null);
    assert.equal(departureOccurrence(schedule, new Date("2026-07-06T12:00:00Z")), "2026-07-06:08:00");
    assert.equal(departureOccurrence(schedule, new Date("2026-11-29T13:00:00Z")), null);
    const fall = { ...schedule, time: "01:30", days: [0] };
    assert.equal(departureOccurrence(fall, new Date("2026-11-01T05:30:00Z")), departureOccurrence(fall, new Date("2026-11-01T06:30:00Z")));
    assert.equal(departureOccurrence({ ...fall, time: "02:59" }, new Date("2026-03-08T07:00:00Z")), null);
});

test("APIs enforce authentication, verified email, channel readiness, optimistic updates and owner isolation", async () => {
    const store = await freshStore(); const { server, request } = await api(store);
    try {
        assert.equal((await request("GET", "", "unknown")).status, 401);
        let current = (await request("GET")).body.data;
        assert.equal(current.settings.emailEnabled, false);
        assert.equal((await request("PUT", "", "unverified", { ...defaultPreferences(), emailEnabled: true, revision: null })).status, 400);
        assert.equal((await request("PUT", "", "owner", { ...defaultPreferences(), browserEnabled: true, revision: null })).status, 400);
        const device = (await request("POST", "/subscriptions", "owner", subscription())).body.data.id;
        const settings = { ...defaultPreferences(), emailEnabled: true, browserEnabled: true, routeIds: ["N"] };
        let saved = await request("PUT", "", "owner", { ...settings, revision: null });
        assert.equal(saved.status, 200); current = saved.body.data;
        assert.equal(current.email, owner.email);
        assert.equal(current.subscriptionIds[0], device);
        assert.equal((await request("PUT", "", "owner", { ...settings, revision: null })).status, 409);
        const stored = await (await store.collections()).preferences.findOne({ _id: owner.uid });
        assert.deepEqual(stored.knownAlertKeys, [alertKey(alert("baseline"))]);
        await request("DELETE", `/subscriptions/${device}`, "other");
        assert.equal((await request("GET")).body.data.subscriptionIds.length, 1);
        assert.equal((await request("GET", "", "other")).body.data.subscriptionIds.length, 0);
        assert.equal((await request("POST", "/test", "owner", { channel: "browser", subscriptionId: "foreign" })).status, 400);
        assert.equal((await request("POST", "/test", "owner", { channel: "browser", subscriptionId: device })).status, 202);
        assert.equal((await request("POST", "/test", "owner", { channel: "browser", subscriptionId: device })).status, 429);
        await request("POST", "/subscriptions", "other", (await (await store.collections()).subscriptions.findOne({ _id: device })).subscription);
        assert.equal((await request("GET")).body.data.subscriptionIds.length, 0);
        assert.equal((await request("GET", "", "other")).body.data.subscriptionIds.length, 1);
    } finally { await close(server); }
});

test("email requires configured sender; unsubscribe GET is safe and POST cancels only email", async () => {
    const store = await freshStore();
    const disabled = await api(store, { config: { ...config, email: false } });
    assert.equal((await disabled.request("PUT", "", "owner", { ...defaultPreferences(), emailEnabled: true, revision: null })).status, 503);
    await close(disabled.server);
    const { server, request } = await api(store);
    try {
        const device = await store.subscribe(owner.uid, subscription(), vapid.publicKey);
        await store.save(owner, { ...defaultPreferences(), emailEnabled: true, browserEnabled: true }, null, []);
        const { preferences, subscriptions } = await store.collections();
        const doc = await preferences.findOne({ _id: owner.uid });
        const link = `/unsubscribe?token=${doc.unsubscribeToken}`;
        assert.equal((await request("GET", link, "unknown")).status, 200);
        assert.equal((await preferences.findOne({ _id: owner.uid })).settings.emailEnabled, true);
        assert.equal((await request("POST", link, "unknown", { confirm: "yes" })).status, 200);
        const updated = await preferences.findOne({ _id: owner.uid });
        assert.equal(updated.settings.emailEnabled, false); assert.equal(updated.settings.browserEnabled, true);
        assert.equal(await subscriptions.countDocuments({ _id: device }), 1);
        assert.equal((await request("POST", "/unsubscribe?token=invalid", "unknown", { confirm: "yes" })).status, 400);
    } finally { await close(server); }
});

test("worker baselines old alerts, deduplicates alerts and departures across restarts, skips stale/unrelated data", async () => {
    const store = await freshStore(); const { users, events } = await store.collections();
    let time = new Date("2026-11-30T13:00:00Z"); let feed = [alert("baseline")]; let stale = false;
    const settings = { ...defaultPreferences(), emailEnabled: true, browserEnabled: true, departure: { ...defaultPreferences().departure, enabled: true } };
    await users.insertOne({ _id: owner.uid, savedCommutes: [{ routeId: "N" }] });
    await store.subscribe(owner.uid, subscription(), vapid.publicKey);
    await store.save(owner, settings, null, [alertKey(feed[0])]);
    const sent = []; const delivery = { push: async (s, p) => sent.push(["browser", p]), email: async (a, p) => { assert.equal(a, owner.email); sent.push(["email", p]); } };
    const options = { store, delivery, config, now: () => time, getAlerts: async () => ({ data: { alerts: feed }, meta: { stale } }) };
    let worker = createNotificationWorker(options);
    await worker.tick(); assert.equal(sent.length, 2); assert.ok(sent.every(([, p]) => p.kind === "departure"));
    await worker.stop(); worker = createNotificationWorker(options);
    await worker.tick(); assert.equal(sent.length, 2);
    feed = [...feed, alert("new"), alert("unrelated", "A"), alert("future", "N", "Later", "upcoming")];
    await worker.tick(); assert.equal(sent.length, 4);
    await worker.tick(); assert.equal(sent.length, 4);
    stale = true; feed.push(alert("stale")); await worker.tick(); assert.equal(sent.length, 4);
    stale = false; feed = feed.filter((a) => a.id !== "stale");
    const prefs = await (await store.collections()).preferences.findOne({ _id: owner.uid });
    await store.save(owner, settings, prefs.revision, feed.filter((a) => a.status === "current").map(alertKey));
    await worker.tick(); assert.equal(sent.length, 4); // preference edits don't repeat today's departure
    time = new Date("2026-12-01T13:00:00Z"); await worker.tick(); assert.equal(sent.length, 6);
    assert.equal(await events.countDocuments({ state: "sent" }), 6);
    await worker.stop();
});

test("worker retries failures without re-sending successful devices, prunes expired subscriptions and honors unsubscribe", async () => {
    const store = await freshStore(); let time = new Date("2026-11-30T13:00:00Z");
    const good = subscription("good"), flaky = subscription("flaky"), expired = subscription("expired");
    await store.subscribe(owner.uid, good, vapid.publicKey); await store.subscribe(owner.uid, flaky, vapid.publicKey); await store.subscribe(owner.uid, expired, vapid.publicKey);
    await store.save(owner, { ...defaultPreferences(), browserEnabled: true, emailEnabled: true, departure: { ...defaultPreferences().departure, enabled: true } }, null, []);
    let failed = false; const sent = [];
    const delivery = { email: async () => sent.push("email"), push: async (s) => {
        if (s.endpoint === expired.endpoint) throw { statusCode: 410 };
        if (s.endpoint === flaky.endpoint && !failed) { failed = true; throw new Error("Temporary failure"); }
        sent.push(s.endpoint);
    } };
    const worker = createNotificationWorker({ store, config, delivery, now: () => time, getAlerts: async () => ({ data: { alerts: [] }, meta: { stale: false } }) });
    await worker.tick(); assert.equal(sent.filter((s) => s === good.endpoint).length, 1);
    time = new Date(+time + 31000); await worker.tick();
    assert.equal(sent.filter((s) => s === good.endpoint).length, 1);
    assert.equal(sent.filter((s) => s === flaky.endpoint).length, 1);
    assert.equal(await (await store.collections()).subscriptions.countDocuments({ uid: owner.uid }), 2);
    const { preferences } = await store.collections();
    const before = sent.length;
    await preferences.updateOne({ _id: owner.uid }, { $set: { "settings.emailEnabled": false, "settings.browserEnabled": false } });
    time = new Date("2026-12-01T13:00:00Z"); await worker.tick(); assert.equal(sent.length, before);
    await worker.stop();
});

test("SMTP transport delivers to a local inbox with working unsubscribe headers; Web Push encrypts payloads", async () => {
    const messages = [];
    const smtp = new SMTPServer({ authOptional: true, disabledCommands: ["AUTH", "STARTTLS"], onData(stream, session, callback) {
        let raw = ""; stream.on("data", (chunk) => { raw += chunk; }); stream.on("end", () => { messages.push({ envelope: session.envelope, raw }); callback(); });
    } });
    await new Promise((resolve, reject) => { smtp.once("error", reject); smtp.listen(0, "127.0.0.1", resolve); });
    const delivery = createDelivery({ NODE_ENV: "test", APP_PUBLIC_URL: "http://localhost:5173", SMTP_HOST: "127.0.0.1", SMTP_PORT: String(smtp.server.address().port), SMTP_FROM: "Greybox <sender@example.test>" });
    try {
        await delivery.email(owner.email, { title: "Time to leave", body: "Test commute", kind: "departure" }, "test-token", "test-id");
        assert.equal(messages.length, 1); assert.equal(messages[0].envelope.rcptTo[0].address, owner.email);
        assert.match(messages[0].raw, /List-Unsubscribe:/); assert.match(messages[0].raw, /test-token/); assert.match(messages[0].raw, /Test commute/);
    } finally { delivery.close(); await new Promise((r) => smtp.close(r)); }
    const request = webPush.generateRequestDetails(subscription(), JSON.stringify({ title: "Private notification" }), { vapidDetails: { subject: "mailto:test@example.test", publicKey: vapid.publicKey, privateKey: vapid.privateKey } });
    assert.equal(request.method, "POST"); assert.equal(request.headers["Content-Encoding"], "aes128gcm");
    assert.equal(request.body.includes(Buffer.from("Private notification")), false);
});

test("service worker hides another account's notifications and opens only Greybox pages", async () => {
    const handlers = {}, shown = [], opened = [], messages = []; let activeOwner = "owner", receipt;
    let windows = [{ url: "https://greybox.example/", postMessage: (value) => messages.push(value) }, { url: "https://other.example/", postMessage: () => assert.fail("Never message another origin") }];
    const context = vm.createContext({ URL, self: { location: { origin: "https://greybox.example" }, addEventListener: (name, callback) => { handlers[name] = callback; },
        registration: { showNotification: async (...args) => shown.push(args) }, clients: { matchAll: async () => windows, openWindow: async (url) => opened.push(url) } } });
    vm.runInContext(await readFile(new URL("../../client/public/notification-sw.js", import.meta.url), "utf8"), context);
    context.readOwner = () => activeOwner;
    context.readReceipt = () => receipt;
    context.writeReceipt = (value) => { receipt = value; };
    vm.runInContext("ownerStore = async (mode, work) => work({ get: (key) => ({ result: key === 'uid' ? readOwner() : readReceipt() }), put: (value) => { writeReceipt(value); } })?.result", context);
    async function push(payload) { let work; handlers.push({ data: { json: () => payload }, waitUntil: (p) => { work = p; } }); await work; }
    await push({ uid: "other", title: "Private", kind: "alert" }); assert.equal(shown.length, 0); assert.equal(receipt, undefined);
    assert.equal(messages.length, 0);
    await push({ uid: "owner", title: "Own alert", body: "Hello", kind: "alert", tag: "one" }); assert.equal(shown.length, 1);
    assert.equal(receipt.title, "Own alert");
    assert.equal(messages.length, 1); assert.equal(messages[0].type, "GREYBOX_NOTIFICATION_RECEIVED"); assert.equal(messages[0].uid, "owner");
    async function queryReceipt(uid) { let work, response; handlers.message({ data: { type: "GREYBOX_DELIVERY_STATUS", uid }, ports: [{ postMessage: (value) => { response = value; } }], waitUntil: (p) => { work = p; } }); await work; return response.receipt; }
    assert.equal((await queryReceipt("owner")).title, "Own alert");
    assert.equal(await queryReceipt("other"), null);
    activeOwner = null; await push({ uid: "owner", title: "Logged out", kind: "alert" }); assert.equal(shown.length, 1);
    assert.equal(messages.length, 1);
    assert.equal(await queryReceipt("owner"), null);
    activeOwner = "owner"; windows = []; let work;
    handlers.notificationclick({ notification: { close() {}, data: { uid: "owner", kind: "alert", url: "https://evil.example" } }, waitUntil: (p) => { work = p; } });
    await work; assert.deepEqual(opened, ["https://greybox.example/#status"]);
});

test("changing an account email pauses the previously verified email destination", async () => {
    const store = await freshStore();
    await store.save(owner, { ...defaultPreferences(), emailEnabled: true }, null, []);
    const state = await store.state({ ...owner, email: "changed@example.test", email_verified: false }, config);
    assert.equal(state.settings.emailEnabled, false);
    assert.equal((await (await store.collections()).preferences.findOne({ _id: owner.uid })).email, null);
});

test("concurrent workers share a lease and do not deliver the same queued job twice", async () => {
    const store = await freshStore();
    await store.save(owner, { ...defaultPreferences(), emailEnabled: true, departure: { ...defaultPreferences().departure, enabled: true } }, null, []);
    let release, entered;
    const waiting = new Promise((resolve) => { release = resolve; });
    const started = new Promise((resolve) => { entered = resolve; });
    let sends = 0;
    const options = { store, config, now: () => new Date("2026-11-30T13:00:00Z"),
        getAlerts: async () => ({ data: { alerts: [] }, meta: { stale: false } }),
        delivery: { email: async () => { sends++; entered(); await waiting; } } };
    const first = createNotificationWorker(options), second = createNotificationWorker(options);
    const tick = first.tick(); await started; await second.tick(); release(); await tick;
    await second.tick(); assert.equal(sends, 1);
    await first.stop(); await second.stop();
});
