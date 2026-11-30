import * as webPush from "web-push";

export function deliveryConfig(env = process.env) {
    let validOrigin = false;
    try {
        const url = new URL(env.APP_PUBLIC_URL);
        validOrigin = url.protocol === "https:" || (env.NODE_ENV !== "production" &&
            url.protocol === "http:" && ["localhost", "127.0.0.1"].includes(url.hostname));
    } catch { /* Only a configured, secure app origin enables push. */ }
    const browser = Boolean(validOrigin && env.VAPID_PUBLIC_KEY && env.VAPID_PRIVATE_KEY && env.VAPID_SUBJECT);
    return { browser, worker: env.NOTIFICATIONS_ENABLED === "true", publicKey: browser ? env.VAPID_PUBLIC_KEY : null };
}

export function createDelivery(env = process.env) {
    const config = deliveryConfig(env);
    return {
        async push(subscription, payload) {
            if (!config.browser) throw new Error("PUSH_NOT_CONFIGURED");
            return webPush.sendNotification(subscription, JSON.stringify(payload), {
                vapidDetails: { subject: env.VAPID_SUBJECT, publicKey: env.VAPID_PUBLIC_KEY, privateKey: env.VAPID_PRIVATE_KEY },
                TTL: 120, urgency: "normal", timeout: 10000,
            });
        },
    };
}
