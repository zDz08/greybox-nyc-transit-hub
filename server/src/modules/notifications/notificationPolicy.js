import { createHash } from "node:crypto";

export const ROUTES = ["1", "2", "3", "4", "5", "6", "6X", "7", "7X", "A", "B", "C", "D", "E", "F", "FX", "G", "J", "Z", "L", "M", "N", "Q", "R", "W", "GS", "FS", "H", "SI"];
const validRoutes = new Set(ROUTES);
export const hash = (value) => createHash("sha256").update(value).digest("hex");
export const defaultPreferences = () => ({
    browserEnabled: false, emailEnabled: false, alertsEnabled: true,
    followSavedLines: true, routeIds: [],
    departure: { enabled: false, time: "08:00", days: [1, 2, 3, 4, 5], label: "Your commute" },
});

export function parsePreferences(body) {
    if (!body || typeof body !== "object" || Array.isArray(body)) return null;
    const { browserEnabled, emailEnabled, alertsEnabled, followSavedLines, routeIds, departure } = body;
    if ([browserEnabled, emailEnabled, alertsEnabled, followSavedLines].some((v) => typeof v !== "boolean")) return null;
    if (!Array.isArray(routeIds) || routeIds.length > ROUTES.length || routeIds.some((r) => !validRoutes.has(r))) return null;
    if (!departure || typeof departure.enabled !== "boolean" || !/^([01]\d|2[0-3]):[0-5]\d$/.test(departure.time)) return null;
    if (!Array.isArray(departure.days) || !departure.days.length || departure.days.length > 7 || departure.days.some((d) => !Number.isInteger(d) || d < 0 || d > 6)) return null;
    if (typeof departure.label !== "string" || !departure.label.trim() || departure.label.length > 80 || /[\r\n]/.test(departure.label)) return null;
    return { browserEnabled, emailEnabled, alertsEnabled, followSavedLines,
        routeIds: [...new Set(routeIds)].sort(),
        departure: { enabled: departure.enabled, time: departure.time, days: [...new Set(departure.days)].sort(), label: departure.label.trim() } };
}

// Restrict outbound Web Push requests to browser-vendor services (not arbitrary user URLs).
export function parseSubscription(body) {
    try {
        const url = new URL(body?.endpoint);
        const host = url.hostname;
        const allowed = ["fcm.googleapis.com", "updates.push.services.mozilla.com", "web.push.apple.com"].includes(host)
            || host.endsWith(".notify.windows.com");
        if (!allowed || url.protocol !== "https:" || url.port || url.username || url.password || url.href.length > 4096) return null;
        const { p256dh, auth } = body.keys ?? {};
        if (typeof p256dh !== "string" || typeof auth !== "string" || !/^[\w-]{86,88}={0,2}$/.test(p256dh) || !/^[\w-]{22,24}={0,2}$/.test(auth)) return null;
        const key = Buffer.from(p256dh, "base64url");
        if (key.length !== 65 || key[0] !== 4 || Buffer.from(auth, "base64url").length !== 16) return null;
        return { endpoint: url.href, keys: { p256dh, auth } };
    } catch { return null; }
}

export function followedRoutes(preferences, saved = []) {
    const routes = new Set(preferences.routeIds);
    if (preferences.followSavedLines) {
        for (const commute of saved) {
            const ids = commute.legs?.map((leg) => leg.routeId) ?? [commute.routeId];
            ids.filter((id) => validRoutes.has(id)).forEach((id) => routes.add(id));
        }
    }
    return [...routes].sort();
}

export function alertKey(alert) {
    return hash(JSON.stringify([alert.id, alert.title, alert.description, alert.type,
        [...alert.routeIds].sort(), alert.activePeriods]));
}

export function matchingAlerts(alerts, routes) {
    const lines = new Set(routes);
    return alerts.filter((a) => a.status === "current" && a.routeIds.some((r) => lines.has(r)));
}

const clock = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit",
    weekday: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
});
const weekday = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
function localParts(now) {
    return Object.fromEntries(clock.formatToParts(now).filter((p) => p.type !== "literal").map((p) => [p.type, p.value]));
}

// A two-minute window tolerates polling jitter; date keys suppress the repeated DST hour.
export function departureOccurrence(departure, now = new Date()) {
    if (!departure.enabled) return null;
    const p = localParts(now);
    if (!departure.days.includes(weekday.indexOf(p.weekday))) return null;
    const [hour, minute] = departure.time.split(":").map(Number);
    const delta = Number(p.hour) * 60 + Number(p.minute) - hour * 60 - minute;
    if (delta < 0 || delta > 1) return null;
    // Do not invent a reminder in the hour skipped when daylight saving starts.
    const candidate = localParts(new Date(+now - delta * 60000));
    if (`${candidate.hour}:${candidate.minute}` !== departure.time) return null;
    return `${p.year}-${p.month}-${p.day}:${departure.time}`;
}

export function alertPayload(alert, uid) {
    return { title: `${alert.routeIds.join(", ")} · Service update`.slice(0, 110),
        body: alert.title.slice(0, 500), kind: "alert", alertId: String(alert.id).slice(0, 200),
        routeId: alert.routeIds[0], fingerprint: alertKey(alert), uid };
}
export function departurePayload(preferences, uid) {
    return { title: "Time to head out", body: `${preferences.departure.label}: your scheduled departure reminder. Check live trains and service alerts before leaving.`, kind: "departure", uid };
}
