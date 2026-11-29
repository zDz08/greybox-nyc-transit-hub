import React, { useEffect, useRef, useState } from "react";
import { sendEmailVerification } from "firebase/auth";
import { useAccount } from "./accountContext.jsx";
import { browserDeliveryStatus, browserPushSupported, connectBrowser, disconnectBrowser, notificationRequest, readNotificationConnection, sendBrowserTest } from "./notificationClient.js";
import { getRouteStyle } from "./routeColors.js";
import "./notificationSettings.css";

const lines = ["1", "2", "3", "4", "5", "6", "6X", "7", "7X", "A", "B", "C", "D", "E", "F", "FX", "G", "J", "Z", "L", "M", "N", "Q", "R", "W", "GS", "FS", "H", "SI"];
const days = [[1, "Mon"], [2, "Tue"], [3, "Wed"], [4, "Thu"], [5, "Fri"], [6, "Sat"], [0, "Sun"]];
const timeFormatter = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
const equal = (a, b) => JSON.stringify(a) === JSON.stringify(b);

export default function NotificationSettings() {
    const { session } = useAccount();
    const user = session.user;
    const [state, setState] = useState(null);
    const [draft, setDraft] = useState(null);
    const [deviceId, setDeviceId] = useState(null);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");
    const [notice, setNotice] = useState("");
    const [reload, setReload] = useState(0);
    const [connectionUnavailable, setConnectionUnavailable] = useState(false);
    const version = useRef(0);
    const connectionVersion = useRef(0);
    const operation = useRef(null);
    const serverSnapshot = useRef(null);

    useEffect(() => {
        const current = ++version.current;
        const controller = new AbortController();
        operation.current = null; serverSnapshot.current = null;
        setBusy(false); setState(null); setDraft(null); setError(""); setNotice("");
        const request = ++connectionVersion.current;
        readNotificationConnection(user, { signal: controller.signal })
            .then((connection) => {
                if (current !== version.current) return;
                if (request === connectionVersion.current) applyConnection(connection, false);
            }).catch((e) => { if (!controller.signal.aborted && current === version.current) setError(e.message); });
        return () => { ++version.current; controller.abort(); };
    }, [user.uid, reload]);

    useEffect(() => {
        const current = version.current;
        const update = () => {
            if (operation.current || document.visibilityState === "hidden") return;
            void refreshState().catch(() => { if (current === version.current) setConnectionUnavailable(true); });
        };
        const timer = setInterval(update, 20000);
        window.addEventListener("focus", update);
        document.addEventListener("visibilitychange", update);
        return () => { clearInterval(timer); window.removeEventListener("focus", update); document.removeEventListener("visibilitychange", update); };
    }, [user.uid, reload]);

    function applyConnection({ state: result, deviceId: id }, preserveDraft = true) {
        const previous = serverSnapshot.current?.settings;
        serverSnapshot.current = result;
        setState(result); setDeviceId(id); setConnectionUnavailable(false);
        setDraft((old) => !preserveDraft || !old || !previous ? result.settings : Object.fromEntries(Object.entries(result.settings).map(([key, value]) => [key, equal(old[key], previous[key]) ? value : old[key]])));
    }

    async function action(run) {
        if (operation.current) return;
        const current = version.current;
        const marker = {}; operation.current = marker; ++connectionVersion.current;
        setBusy(true); setError(""); setNotice("");
        try { await run(() => current === version.current); }
        catch (e) {
            if (current === version.current) {
                try { await refreshState(); } catch { if (current === version.current) setConnectionUnavailable(true); }
                if (current === version.current) setError(e.message);
            }
        }
        finally { if (current === version.current && operation.current === marker) { operation.current = null; setBusy(false); } }
    }
    function change(key, value) { setDraft((old) => ({ ...old, [key]: value })); setNotice(""); }
    function changeDeparture(key, value) { change("departure", { ...draft.departure, [key]: value }); }
    async function refreshState(preserveDraft = true) {
        const current = version.current, request = ++connectionVersion.current;
        const connection = await readNotificationConnection(user);
        if (current === version.current && request === connectionVersion.current) applyConnection(connection, preserveDraft);
        return connection.state;
    }
    const connected = !connectionUnavailable && state?.subscriptionIds.includes(deviceId);
    const dirty = state && !equal(draft, state.settings);
    const hasChannels = draft?.browserEnabled || draft?.emailEnabled;
    const savedLines = session.profile?.savedCommutes.flatMap((item) => item.legs?.map((leg) => leg.routeId) ?? (item.routeId ? [item.routeId] : [])) ?? [];
    const watchedLines = draft ? [...new Set([...draft.routeIds, ...(draft.followSavedLines ? savedLines : [])])] : [];

    return <section className="notification-settings" aria-labelledby="notification-settings-title">
        <header className="notification-settings__header">
            <span className="notification-settings__eyebrow">STAY A STEP AHEAD</span>
            <h2 id="notification-settings-title">Commute reminders</h2>
            <p>Service changes on your lines. A nudge when it's time to leave.</p>
        </header>
        {!state ? <div className="notification-settings__body">
            {error ? <><p role="alert" className="notification-settings__error">{error}</p><button type="button" onClick={() => setReload((n) => n + 1)}>Try again</button></> : <p role="status">Loading your reminders…</p>}
        </div> : <form onSubmit={(event) => {
            event.preventDefault();
            void action(async (current) => {
                await notificationRequest(user, "", { method: "PUT", body: JSON.stringify({ ...draft, revision: state.revision }) });
                if (!current()) return;
                await refreshState(false); if (current()) setNotice("Reminder preferences saved.");
            });
        }}>
            <fieldset disabled={busy}>
                {!state.delivery.workerEnabled && <p className="notification-settings__warning" role="status">Delivery is paused on this server. You can prepare your preferences; reminders start when the team enables the notification service.</p>}
                <div className="notification-settings__section">
                    <h3>How you'd like to hear from us</h3>
                    <div className="notification-settings__channel">
                        <div><strong>Browser notifications</strong><p>Updates on this device, even when the Greybox tab is closed. Browser and system restrictions may apply.</p>
                            <span className={`notification-settings__badge ${connected && state.settings.browserEnabled ? "is-on" : ""}`}>{!browserPushSupported() ? "Not supported here" : !state.delivery.browserConfigured ? "Setup needed" : connectionUnavailable ? "Connection not verified" : connected ? state.settings.browserEnabled ? "Connected" : draft.browserEnabled ? "Save to activate" : "Reminders off" : "Not connected"}</span>
                        </div>
                        <button type="button" disabled={!browserPushSupported() || !state.delivery.browserConfigured} onClick={() => void action(async (current) => {
                            if (connected) {
                                await disconnectBrowser(user);
                                if (!current()) return;
                                setDeviceId(null);
                                const next = await refreshState();
                                if (!next.subscriptionIds.length) change("browserEnabled", false);
                                setNotice("This browser is disconnected. Save any other preference changes below.");
                            } else {
                                const id = await connectBrowser(user);
                                if (!current()) return;
                                setDeviceId(id); const next = await refreshState(); change("browserEnabled", true);
                                setNotice(next.settings.browserEnabled ? "Browser reconnected. Reminders are enabled." : "Browser connected. Save preferences below to start reminders.");
                            }
                        })}>{connected ? "Disconnect this browser" : "Enable this browser"}</button>
                    </div>
                    {state.subscriptionIds.length > 0 && <label className="notification-settings__check"><input type="checkbox" checked={draft.browserEnabled} onChange={(e) => change("browserEnabled", e.target.checked)} />Allow reminders on my connected browsers</label>}
                    {connectionUnavailable && <p className="notification-settings__hint" role="status">Could not verify this browser's connection. Refresh status before sending a test.</p>}
                    {!state.delivery.browserConfigured && <p className="notification-settings__hint">The team needs to configure browser delivery before you can connect a device.</p>}
                    <div className="notification-settings__channel">
                        <div><strong>Email reminders</strong><p>Account email: {state.email || "No account email"}. Verification is required before sending.</p>
                            <span className={`notification-settings__badge ${draft.emailEnabled ? "is-on" : ""}`}>{!state.delivery.emailConfigured ? "Sender not connected" : !state.emailVerified ? "Verify email first" : draft.emailEnabled ? "Enabled" : "Off"}</span>
                        </div>
                        <label className="notification-settings__check"><input type="checkbox" checked={draft.emailEnabled} disabled={!state.delivery.emailConfigured || !state.emailVerified} onChange={(e) => change("emailEnabled", e.target.checked)} />Enable email</label>
                    </div>
                    {!state.delivery.emailConfigured && <p className="notification-settings__hint">An email sender has not been configured on this server yet. Browser reminders work independently.</p>}
                    {!state.emailVerified && state.email && <div className="notification-settings__inline-actions">
                        <button type="button" onClick={() => void action(async (current) => {
                            await sendEmailVerification(user);
                            if (current()) setNotice("Verification email sent. Open its link, then choose Check verification.");
                        })}>Send verification email</button>
                        <button type="button" onClick={() => void action(async (current) => {
                            await user.reload(); await user.getIdToken(true);
                            if (!current()) return;
                            const next = await refreshState(); setNotice(next.emailVerified ? "Email verified. You can enable email reminders once the sender is connected." : "Email is not verified yet. Open the link in your inbox first.");
                        })}>Check verification</button>
                    </div>}
                </div>
                <div className="notification-settings__section">
                    <label className="notification-settings__check notification-settings__toggle"><input type="checkbox" checked={draft.alertsEnabled} onChange={(e) => change("alertsEnabled", e.target.checked)} /><strong>New service alerts</strong></label>
                    <p>Notify me when MTA publishes or updates a current alert on my lines. Existing alerts are not sent when I first enable this.</p>
                    {state.alertsWaitingForBaseline && <p className="notification-settings__hint" role="status">Service alerts are waiting for current MTA data. Test notifications and departure reminders can still be delivered.</p>}
                    <label className="notification-settings__check"><input type="checkbox" checked={draft.followSavedLines} onChange={(e) => change("followSavedLines", e.target.checked)} />Include lines from my saved station directions</label>
                    <p className="notification-settings__hint">Saved origin–destination pairs do not select a fixed line. Add the lines you want to follow below. Alerts cover the whole line and may apply to another direction.</p>
                    <div className="notification-settings__lines" role="group" aria-label="Additional lines to follow">
                        {lines.map((line) => <button type="button" key={line} aria-label={`Follow line ${line}`} aria-pressed={draft.routeIds.includes(line)} style={getRouteStyle(line)} onClick={() => change("routeIds", draft.routeIds.includes(line) ? draft.routeIds.filter((r) => r !== line) : [...draft.routeIds, line].sort())}>{line}</button>)}
                    </div>
                    <p className="notification-settings__hint">{watchedLines.length ? `Following: ${watchedLines.join(", ")}` : "No lines selected yet. Departure reminders can still be used."}</p>
                </div>
                <div className="notification-settings__section">
                    <label className="notification-settings__check notification-settings__toggle"><input type="checkbox" checked={draft.departure.enabled} onChange={(e) => changeDeparture("enabled", e.target.checked)} /><strong>Time to leave</strong></label>
                    <p>A recurring reminder at your chosen departure time, in New York time (ET). This is a scheduled nudge, not a prediction that you'll catch a particular train.</p>
                    <div className="notification-settings__schedule">
                        <label>Departure time<input type="time" required value={draft.departure.time} onChange={(e) => changeDeparture("time", e.target.value)} /></label>
                        <label>Reminder name<input type="text" maxLength={80} required value={draft.departure.label} onChange={(e) => changeDeparture("label", e.target.value)} placeholder="Morning commute" /></label>
                    </div>
                    <div className="notification-settings__days" role="group" aria-label="Reminder days">{days.map(([id, label]) => <button type="button" key={id} aria-pressed={draft.departure.days.includes(id)} onClick={() => changeDeparture("days", draft.departure.days.includes(id) ? draft.departure.days.filter((d) => d !== id) : [...draft.departure.days, id].sort())}>{label}</button>)}</div>
                    {!draft.departure.days.length && <p className="notification-settings__warning">Choose at least one day.</p>}
                </div>
                <div className="notification-settings__footer">
                    <p>{dirty ? "You have unsaved changes." : !hasChannels ? "All delivery channels are off." : "You can turn reminders off at any time."}</p>
                    <button className="notification-settings__primary" type="submit" disabled={!dirty || !draft.departure.days.length}>Save preferences</button>
                </div>
                {error && <p role="alert" className="notification-settings__error">{error}</p>}
                {notice && <p role="status" className="notification-settings__notice">{notice}</p>}
                <div className="notification-settings__testing">
                    <h3>Check your connection</h3><p>Save your preferences before sending a test. Tests are limited to one per channel per minute.</p>
                    <p>Sent means the delivery service accepted the message. Check browser receipt to confirm this browser received it. System notification settings and Focus mode can still hide banners.</p>
                    <div className="notification-settings__inline-actions">
                        {["browser", "email"].map((channel) => <button type="button" key={channel} disabled={dirty || !state.delivery.workerEnabled || !state.delivery[`${channel}Configured`] || !state.settings[`${channel}Enabled`] || (channel === "browser" && !connected)} onClick={() => void action(async (current) => {
                            const result = channel === "browser" ? await sendBrowserTest(user) : await notificationRequest(user, "/test", { method: "POST", body: JSON.stringify({ channel }) });
                            if (current()) { setNotice(result.message); await refreshState(); }
                        })}>Send test {channel === "browser" ? "notification" : "email"}</button>)}
                        <button type="button" onClick={() => void action(async () => { await refreshState(); setNotice("Delivery status refreshed."); })}>Refresh status</button>
                        <button type="button" disabled={!connected} onClick={() => void action(async (current) => {
                            const result = await browserDeliveryStatus(user.uid);
                            if (current()) setNotice(result.receipt ? `Browser received: ${result.receipt.title} — ${timeFormatter.format(new Date(result.receipt.receivedAt))} ET. If no banner appeared, check system notifications and Focus mode.` : `Site notification permission: ${result.permission}. No browser receipt recorded yet. Send a new test after connecting this browser.`);
                        })}>Check browser receipt</button>
                    </div>
                    {state.recent.length > 0 && <ul className="notification-settings__history" aria-label="Recent notification deliveries">{state.recent.map((item) => <li key={item.id}><span>{item.title}<small>{timeFormatter.format(new Date(item.createdAt))} ET</small></span><span className="notification-settings__badge">{({ sent: "Sent", pending: "Queued", sending: "Sending", retrying: "Retrying", failed: "Failed", cancelled: "Not sent" })[item.state] || item.state}</span></li>)}</ul>}
                </div>
            </fieldset>
        </form>}
    </section>;
}
