import React, { useEffect, useState } from "react";
import "./notificationToast.css";

export default function NotificationToast({ uid }) {
    const [received, setReceived] = useState(null);
    useEffect(() => {
        setReceived(null);
        const onMessage = ({ data }) => {
            if (uid && data?.type === "GREYBOX_NOTIFICATION_RECEIVED" && data.uid === uid
                && ["test", "alert", "departure"].includes(data.kind)) setReceived(data);
        };
        navigator.serviceWorker?.addEventListener("message", onMessage);
        return () => navigator.serviceWorker?.removeEventListener("message", onMessage);
    }, [uid]);
    if (!received || received.uid !== uid) return null;
    return <aside className="notification-toast" role="status" aria-live="polite" aria-atomic="true">
        <div><span className="notification-toast__label">GREYBOX · RECEIVED IN THIS BROWSER</span>
            <strong>{received.title}</strong><p>{received.body}</p>
            {received.kind === "test" && <small>This confirms Web Push receipt. System banners are controlled separately by your device.</small>}
        </div>
        <button type="button" aria-label="Dismiss notification" onClick={() => setReceived(null)}>×</button>
    </aside>;
}
