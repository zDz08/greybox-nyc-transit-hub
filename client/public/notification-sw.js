/* Web Push only. This worker never intercepts or caches map/API requests. */
const databaseName = "greybox-notifications";
function ownerStore(mode, work) {
    return new Promise((resolve, reject) => {
        const request = indexedDB.open(databaseName, 1);
        request.onupgradeneeded = () => request.result.createObjectStore("session");
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
            const db = request.result;
            const transaction = db.transaction("session", mode);
            const result = work(transaction.objectStore("session"));
            transaction.oncomplete = () => { const value = result?.result; db.close(); resolve(value); };
            transaction.onerror = () => { db.close(); reject(transaction.error); };
        };
    });
}
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));
self.addEventListener("message", (event) => {
    if (event.data?.type === "GREYBOX_DELIVERY_STATUS") {
        event.waitUntil((async () => {
            const owner = await ownerStore("readonly", (store) => store.get("uid"));
            const receipt = owner === event.data.uid ? await ownerStore("readonly", (store) => store.get("lastReceipt")) : null;
            event.ports[0]?.postMessage({ receipt: receipt?.uid === event.data.uid ? receipt : null });
        })());
        return;
    }
    if (event.data?.type !== "GREYBOX_OWNER") return;
    event.waitUntil(ownerStore("readwrite", (store) => store.put(event.data.uid ?? null, "uid"))
        .then(() => event.ports[0]?.postMessage({ ok: true })));
});
self.addEventListener("push", (event) => {
    event.waitUntil((async () => {
        let payload;
        try { payload = event.data?.json(); } catch { return; }
        const owner = await ownerStore("readonly", (store) => store.get("uid"));
        if (!owner || payload?.uid !== owner || !["alert", "departure", "test"].includes(payload.kind)) return;
        const clients = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
        for (const client of clients) {
            if (new URL(client.url).origin === self.location.origin) client.postMessage({
                type: "GREYBOX_NOTIFICATION_RECEIVED", uid: owner, title: payload.title, body: payload.body, kind: payload.kind,
            });
        }
        await self.registration.showNotification(payload.title, {
            icon: "/greybox-wordmark-192.png",
            body: payload.body, tag: payload.tag, data: { uid: owner, kind: payload.kind },
        });
        await ownerStore("readwrite", (store) => store.put({ uid: owner, title: payload.title, receivedAt: new Date().toISOString() }, "lastReceipt"));
    })());
});
self.addEventListener("notificationclick", (event) => {
    event.notification.close();
    event.waitUntil((async () => {
        const owner = await ownerStore("readonly", (store) => store.get("uid"));
        if (!owner || owner !== event.notification.data?.uid) return;
        const page = event.notification.data.kind === "alert" ? "status" : event.notification.data.kind === "departure" ? "saved" : "settings";
        const url = `${self.location.origin}/#${page}`;
        const clients = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
        const client = clients.find((item) => new URL(item.url).origin === self.location.origin);
        if (client) {
            await client.focus();
            client.postMessage({ type: "GREYBOX_OPEN", page });
        } else await self.clients.openWindow(url);
    })());
});
