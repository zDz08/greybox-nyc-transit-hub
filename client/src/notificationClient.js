export const browserPushSupported = () => typeof window !== "undefined" && window.isSecureContext
    && "Notification" in window && "serviceWorker" in navigator && "PushManager" in window;

export async function notificationRequest(user, path = "", options = {}) {
    const token = await user.getIdToken();
    const response = await fetch(`/api/notifications${path}`, {
        ...options, cache: "no-store", signal: options.signal ?? AbortSignal.timeout(15000),
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    });
    if (response.status === 204) return null;
    const result = await response.json();
    if (!response.ok) throw Object.assign(new Error(result.error?.message || "Could not update reminders. Please try again."), { code: result.error?.code, status: response.status });
    return result.data;
}
const endpointId = async (endpoint) => [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(endpoint)))].map((b) => b.toString(16).padStart(2, "0")).join("");

async function sendOwner(registration, uid) {
    const worker = registration?.active;
    if (!worker) return;
    await new Promise((resolve, reject) => {
        const channel = new MessageChannel();
        const timer = setTimeout(() => { channel.port1.close(); reject(new Error("Could not connect browser notifications. Try again.")); }, 5000);
        channel.port1.onmessage = () => { clearTimeout(timer); channel.port1.close(); resolve(); };
        worker.postMessage({ type: "GREYBOX_OWNER", uid }, [channel.port2]);
    });
}
export async function syncNotificationOwner(uid) {
    if (!browserPushSupported()) return;
    const registration = await navigator.serviceWorker.getRegistration("/");
    if (registration?.active?.scriptURL.endsWith("/notification-sw.js")) await sendOwner(registration, uid);
}

const publicKeyBytes = (key) => Uint8Array.from(atob(key.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
const usesKey = (subscription, key) => {
    if (!key || !subscription?.options?.applicationServerKey) return false;
    const actual = new Uint8Array(subscription.options.applicationServerKey), expected = publicKeyBytes(key);
    return actual.length === expected.length && actual.every((v, i) => v === expected[i]);
};

export async function localSubscriptionId(publicKey) {
    if (!browserPushSupported()) return null;
    try {
        if (Notification.permission !== "granted") return null;
        const registration = await navigator.serviceWorker.getRegistration("/");
        if (!registration?.active?.scriptURL.endsWith("/notification-sw.js")) return null;
        const subscription = await registration?.pushManager.getSubscription();
        if (publicKey && !usesKey(subscription, publicKey)) return null;
        return subscription ? endpointId(subscription.endpoint) : null;
    } catch { return null; }
}

export async function readNotificationConnection(user, options = {}) {
    const state = await notificationRequest(user, "", options);
    const deviceId = state.delivery.browserConfigured ? await localSubscriptionId(state.delivery.publicKey) : null;
    return { state, deviceId, connected: Boolean(deviceId && state.subscriptionIds.includes(deviceId)) };
}

export async function sendBrowserTest(user) {
    const connection = await readNotificationConnection(user);
    if (!connection.connected) throw Object.assign(new Error("This browser is no longer connected. Choose Enable this browser to reconnect, then save preferences."), { code: "BROWSER_NOT_CONNECTED" });
    return notificationRequest(user, "/test", { method: "POST", body: JSON.stringify({ channel: "browser", subscriptionId: connection.deviceId }) });
}

export async function browserDeliveryStatus(uid) {
    if (!browserPushSupported()) throw new Error("Browser notifications are not supported here.");
    const registration = await navigator.serviceWorker.getRegistration("/");
    if (!registration?.active?.scriptURL.endsWith("/notification-sw.js")) throw new Error("Connect this browser first.");
    await registration.update();
    return new Promise((resolve, reject) => {
        const channel = new MessageChannel();
        const timer = setTimeout(() => { channel.port1.close(); reject(new Error("The browser notification worker is updating. Try checking again.")); }, 5000);
        channel.port1.onmessage = ({ data }) => { clearTimeout(timer); channel.port1.close(); resolve({ permission: Notification.permission, receipt: data.receipt }); };
        registration.active.postMessage({ type: "GREYBOX_DELIVERY_STATUS", uid }, [channel.port2]);
    });
}

export async function connectBrowser(user) {
    if (!browserPushSupported()) throw new Error("This browser does not support Web Push here. Use HTTPS or localhost in a supported browser.");
    // Called only by the Enable button, never on page load.
    const permission = await Notification.requestPermission();
    if (permission !== "granted") throw new Error(permission === "denied" ? "Notifications are blocked. Allow them in this site's browser settings, then try again." : "Notification permission was not granted.");
    const state = await notificationRequest(user);
    const publicKey = state.delivery.publicKey;
    if (!state.delivery.browserConfigured || !publicKey) throw new Error("Browser delivery has not been configured on this server.");
    await navigator.serviceWorker.register("/notification-sw.js", { scope: "/" });
    const registration = await navigator.serviceWorker.ready;
    await sendOwner(registration, user.uid);
    const key = publicKeyBytes(publicKey);
    let subscription = await registration.pushManager.getSubscription();
    if (subscription && !usesKey(subscription, publicKey)) { await subscription.unsubscribe(); subscription = null; }
    subscription ??= await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
    const result = await notificationRequest(user, "/subscriptions", { method: "POST", body: JSON.stringify({ ...subscription.toJSON(), applicationServerKey: publicKey }) });
    return result.id;
}

export async function disconnectBrowser(user) {
    if (!browserPushSupported()) return;
    const registration = await navigator.serviceWorker.getRegistration("/");
    if (!registration) return;
    // Clear the owner first, even if the API is offline. A shared browser must
    // not display the previous account's push messages after sign-out.
    await sendOwner(registration, null);
    const subscription = await registration.pushManager.getSubscription();
    if (subscription) {
        const id = await endpointId(subscription.endpoint);
        try { await notificationRequest(user, `/subscriptions/${id}`, { method: "DELETE" }); }
        finally { await subscription.unsubscribe(); }
    }
}
