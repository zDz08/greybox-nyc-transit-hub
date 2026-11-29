import * as webPush from "web-push";
import * as nodemailer from "nodemailer";

export function deliveryConfig(env = process.env) {
    let publicUrl = "";
    try {
        const url = new URL(env.APP_PUBLIC_URL);
        if (url.protocol === "https:" || (env.NODE_ENV !== "production" && url.protocol === "http:" && ["localhost", "127.0.0.1"].includes(url.hostname))) publicUrl = url.origin;
    } catch { /* Explicit configuration is required for external links. */ }
    const port = Number(env.SMTP_PORT || 587);
    const browser = Boolean(publicUrl && env.VAPID_PUBLIC_KEY && env.VAPID_PRIVATE_KEY && env.VAPID_SUBJECT);
    const email = Boolean(publicUrl && env.SMTP_HOST && env.SMTP_FROM && Number.isInteger(port) && port > 0 && port <= 65535 && Boolean(env.SMTP_USER) === Boolean(env.SMTP_PASS));
    return { publicUrl, browser, email, worker: env.NOTIFICATIONS_ENABLED === "true", publicKey: browser ? env.VAPID_PUBLIC_KEY : null };
}

export function createDelivery(env = process.env) {
    const config = deliveryConfig(env);
    const mailer = config.email ? nodemailer.createTransport({
        host: env.SMTP_HOST, port: Number(env.SMTP_PORT || 587), secure: env.SMTP_SECURE === "true",
        ...(env.SMTP_USER ? { auth: { user: env.SMTP_USER, pass: env.SMTP_PASS } } : {}),
        requireTLS: env.NODE_ENV === "production" && env.SMTP_SECURE !== "true",
        connectionTimeout: 10000, greetingTimeout: 10000, socketTimeout: 15000,
    }) : null;
    return {
        async push(subscription, payload) {
            if (!config.browser) throw new Error("PUSH_NOT_CONFIGURED");
            return webPush.sendNotification(subscription, JSON.stringify(payload), {
                vapidDetails: { subject: env.VAPID_SUBJECT, publicKey: env.VAPID_PUBLIC_KEY, privateKey: env.VAPID_PRIVATE_KEY },
                TTL: 120, urgency: "normal", timeout: 10000,
            });
        },
        async email(address, payload, unsubscribeToken, messageId) {
            if (!mailer) throw new Error("EMAIL_NOT_CONFIGURED");
            const unsubscribe = `${config.publicUrl}/api/notifications/unsubscribe?token=${encodeURIComponent(unsubscribeToken)}`;
            const url = `${config.publicUrl}/#${payload.kind === "alert" ? "status" : "saved"}`;
            return mailer.sendMail({
                from: env.SMTP_FROM, to: address, subject: `Greybox: ${payload.title.replace(/[\r\n]/g, " ")}`,
                messageId: `<${messageId}@${new URL(config.publicUrl).hostname}>`,
                text: `${payload.title}\n\n${payload.body}\n\nOpen Greybox: ${url}\n\nEstimates and service notices may change.\nYou enabled these reminders in Greybox Settings.\nTurn off email reminders: ${unsubscribe}\n`,
                headers: { "List-Unsubscribe": `<${unsubscribe}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" },
                disableFileAccess: true, disableUrlAccess: true,
            });
        },
        close() { mailer?.close(); },
    };
}
