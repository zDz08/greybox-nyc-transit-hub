import assert from "node:assert/strict";
import { createECDH, createHash } from "node:crypto";
import { afterEach, test } from "node:test";
import { connectBrowser, readNotificationConnection, sendBrowserTest } from "../../client/src/notificationClient.js";

const user = { uid: "test-owner", getIdToken: async () => "test-token" };
const key = () => { const ecdh = createECDH("prime256v1"); ecdh.generateKeys(); return ecdh.getPublicKey().toString("base64url"); };
const idFor = (endpoint) => createHash("sha256").update(endpoint).digest("hex");
let restore = [];
function setGlobal(name, value) {
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, name);
    restore.push(() => descriptor ? Object.defineProperty(globalThis, name, descriptor) : delete globalThis[name]);
    Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
}
afterEach(() => { restore.reverse().forEach((undo) => undo()); restore = []; });

function fixture() {
    const publicKey = key(), requests = [];
    let current;
    const notification = { permission: "granted", requestPermission: async () => notification.permission };
    const registration = { active: { scriptURL: "http://localhost/notification-sw.js", postMessage: (message, ports) => { ports[0].postMessage({ ok: true }); ports[0].close(); } }, pushManager: {
        getSubscription: async () => current,
        subscribe: async ({ applicationServerKey }) => { current = device(Buffer.from(applicationServerKey).toString("base64url")); return current; },
    } };
    function device(applicationKey = publicKey) {
        return { endpoint: "https://fcm.googleapis.com/fcm/send/client-fixture", options: { applicationServerKey: Uint8Array.from(Buffer.from(applicationKey, "base64url")) },
            unsubscribe: async () => { current = null; return true; }, toJSON() { return { endpoint: this.endpoint, keys: { p256dh: "fixture", auth: "fixture" } }; } };
    }
    current = device();
    const state = { delivery: { browserConfigured: true, publicKey }, settings: { browserEnabled: true }, subscriptionIds: [idFor(current.endpoint)] };
    setGlobal("window", { isSecureContext: true, Notification: notification, PushManager: class {} });
    setGlobal("Notification", notification);
    setGlobal("navigator", { serviceWorker: { getRegistration: async () => registration, register: async () => registration, ready: Promise.resolve(registration) } });
    let rejectTest = false;
    setGlobal("fetch", async (path, options) => {
        const body = options.body && JSON.parse(options.body); requests.push({ path, method: options.method || "GET", body });
        let status = 200, result;
        if (path.endsWith("/subscriptions")) result = { data: { id: idFor(current.endpoint) } };
        else if (path.endsWith("/test")) {
            status = rejectTest ? 400 : 202;
            result = rejectTest ? { error: { code: "BROWSER_NOT_CONNECTED", message: "Enable this browser first." } } : { data: { id: "test-job", message: "Queued" } };
        } else result = { data: state };
        return { ok: status < 400, status, json: async () => result };
    });
    return { state, requests, notification, device, setDevice: (device) => { current = device; }, rejectTest: () => { rejectTest = true; } };
}

test("sending a test rechecks server membership instead of trusting a stale Connected badge", async () => {
    const f = fixture(); assert.equal((await readNotificationConnection(user)).connected, true);
    f.state.subscriptionIds = [];
    await assert.rejects(sendBrowserTest(user), { code: "BROWSER_NOT_CONNECTED" });
    assert.equal(f.requests.filter((r) => r.path.endsWith("/test")).length, 0);
    assert.equal((await readNotificationConnection(user)).connected, false);
});

test("permission revocation, missing subscriptions and changed VAPID keys are disconnected", async () => {
    const f = fixture();
    f.notification.permission = "denied"; assert.equal((await readNotificationConnection(user)).connected, false);
    f.notification.permission = "granted"; f.setDevice(null); assert.equal((await readNotificationConnection(user)).connected, false);
    f.setDevice(f.device(key())); assert.equal((await readNotificationConnection(user)).connected, false);
    assert.equal(f.requests.every((r) => r.method === "GET"), true); // Checks never reconnect or request permission.
});

test("reconnecting fetches the current server key and replaces an old-key browser subscription", async () => {
    const f = fixture(); f.setDevice(f.device(key()));
    const id = await connectBrowser(user, "stale-key-from-old-page");
    const posted = f.requests.find((r) => r.path.endsWith("/subscriptions"));
    assert.equal(posted.body.applicationServerKey, f.state.delivery.publicKey);
    assert.equal(id, idFor(posted.body.endpoint));
    assert.equal((await readNotificationConnection(user)).connected, true);
});

test("fresh browser tests use the verified device and retain backend error codes for recovery", async () => {
    const f = fixture();
    assert.equal((await sendBrowserTest(user)).id, "test-job");
    assert.equal(f.requests.at(-1).body.subscriptionId, f.state.subscriptionIds[0]);
    f.rejectTest(); await assert.rejects(sendBrowserTest(user), { code: "BROWSER_NOT_CONNECTED", status: 400 });
});
