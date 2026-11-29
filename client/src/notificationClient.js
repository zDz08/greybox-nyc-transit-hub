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
    if (!response.ok) throw new Error(result.error?.message || "Could not update reminders. Please try again.");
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

export async function localSubscriptionId() {
    if (!browserPushSupported()) return null;
    try {
        const registration = await navigator.serviceWorker.getRegistration("/");
        const subscription = await registration?.pushManager.getSubscription();
        return subscription ? endpointId(subscription.endpoint) : null;
    } catch { return null; }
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

export async function connectBrowser(user, publicKey) {
    if (!browserPushSupported()) throw new Error("This browser does not support Web Push here. Use HTTPS or localhost in a supported browser.");
    // Called only by the Enable button, never on page load.
    const permission = await Notification.requestPermission();
    if (permission !== "granted") throw new Error(permission === "denied" ? "Notifications are blocked. Allow them in this site's browser settings, then try again." : "Notification permission was not granted.");
    await navigator.serviceWorker.register("/notification-sw.js", { scope: "/" });
    const registration = await navigator.serviceWorker.ready;
    await sendOwner(registration, user.uid);
    const key = Uint8Array.from(atob(publicKey.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
    let subscription = await registration.pushManager.getSubscription();
    if (subscription?.options.applicationServerKey) {
        const old = new Uint8Array(subscription.options.applicationServerKey);
        if (old.length !== key.length || old.some((v, i) => v !== key[i])) { await subscription.unsubscribe(); subscription = null; }
    }
    subscription ??= await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
    const result = await notificationRequest(user, "/subscriptions", { method: "POST", body: JSON.stringify(subscription.toJSON()) });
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
