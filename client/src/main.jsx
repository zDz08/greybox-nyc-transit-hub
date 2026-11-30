import React, { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import Account from "./account.jsx";
import { AccountProvider } from "./accountContext.jsx";
import SavedCommutes from "./savedCommutes.jsx";
import TransitMap from "./transitMap.jsx";
import ServiceStatus from "./serviceStatus.jsx";
import { ServiceAlertsProvider } from "./serviceAlertsContext.jsx";
import "./app.css";

const pages = [
    { id: "map", label: "Map" },
    { id: "saved", label: "Saved" },
    { id: "status", label: "Status" },
    { id: "settings", label: "Settings" },
];

function GreyboxWordmark() {
    return (
        <span className="greybox-wordmark">
            <strong>Greybox</strong>
            <span>NYC Transit Hub</span>
        </span>
    );
}

function NavigationIcon({ name }) {
    const paths = {
        map: "M3 5l6-2 6 2 6-2v16l-6 2-6-2-6 2V5z M9 3v16 M15 5v16",
        saved: "M6 3h12v18l-6-4-6 4V3z",
        status: "M3 12h4l3-7 4 14 3-7h4",
        settings:
            "M4 7h16 M4 17h16 M8 4v6 M16 14v6",
    };

    return (
        <svg
            width="24"
            height="24"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.8"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
        >
            <path d={paths[name]} />
        </svg>
    );
}

function initialNotificationTarget() {
    const [page, query] = window.location.hash.slice(1).split("?");
    const alertId = page === "status" ? new URLSearchParams(query).get("alert") : null;
    return { page: pages.some(item => item.id === page) ? page : "map", alertId };
}

function App() {
    const [initialTarget] = useState(initialNotificationTarget);
    const [activePage, setActivePage] = useState(initialTarget.page);
    const [requestedCommute, setRequestedCommute] = useState(null);
    const [stations, setStations] = useState([]);
    const [accessibilityMode, setAccessibilityMode] = useState(false);
    const [adaOnly, setAdaOnly] = useState(false);
    const [statusRequest, setStatusRequest] = useState(() =>
        initialTarget.alertId ? { alertId: initialTarget.alertId, tab: "auto" } : null
    );
    const [notificationClick, setNotificationClick] = useState(0);

    useEffect(() => {
        const openNotification = (event) => {
            if (event.data?.type === "GREYBOX_OPEN" && pages.some((page) => page.id === event.data.page)) {
                const { page, alertId } = event.data;
                setStatusRequest(page === "status" && alertId ? { alertId, tab: "auto" } : null);
                setNotificationClick(count => count + 1);
                setActivePage(event.data.page);
            }
        };
        navigator.serviceWorker?.addEventListener("message", openNotification);
        return () => navigator.serviceWorker?.removeEventListener("message", openNotification);
    }, []);

    function openAlerts(routeId, tab, alertId = null) {
        setStatusRequest({ routeId, tab, alertId });
        setActivePage("status");
    }

    return (
        <div className="app-shell">
            <nav className="app-nav" aria-label="Main navigation">
                <div className="app-brand">
                    <GreyboxWordmark />
                </div>

                <div className="app-nav__items">
                    {pages.map((page) => (
                        <button
                            key={page.id}
                            type="button"
                            className="app-nav__button"
                            aria-label={page.label}
                            aria-current={
                                activePage === page.id ? "page" : undefined
                            }
                            onClick={() => {
                                if (page.id === "status") setStatusRequest(null);
                                setActivePage(page.id);
                            }}
                        >
                            {page.id === "map" && (
                                <span className="mobile-map-wordmark" aria-hidden="true">
                                    <strong>G</strong>
                                    <span>Greybox</span>
                                </span>
                            )}
                            <NavigationIcon name={page.id} />
                            <span className={page.id === "map" ? "map-nav-label" : undefined}>{page.label}</span>
                        </button>
                    ))}
                </div>
            </nav>

            <main className="app-content">
                <div
                    className="app-map-page"
                    hidden={activePage !== "map"}
                >
                    <TransitMap
                        requestedCommute={requestedCommute}
                        stations={stations}
                        setStations={setStations}
                        accessibilityMode={accessibilityMode}
                        setAccessibilityMode={setAccessibilityMode}
                        adaOnly={adaOnly}
                        setAdaOnly={setAdaOnly}
                        onOpenAlerts={openAlerts}
                        onSignIn={() => setActivePage("settings")}
                    />
                </div>

                {activePage === "saved" && (
                    <section className="app-page saved-page" aria-labelledby="saved-title">
                        <header className="app-page__header">
                            <p className="app-eyebrow">YOUR COMMUTE</p>
                            <h1 id="saved-title">Saved</h1>
                            <p>Your regular stations and directions, in one place.</p>
                        </header>

                        <SavedCommutes
                            stations={stations}
                            accessibilityMode={accessibilityMode}
                            adaOnly={accessibilityMode && adaOnly}
                            onOpenAlerts={openAlerts}
                            onExplore={() => setActivePage("map")}
                            onSignIn={() => setActivePage("settings")}
                            onOpen={(commute) => {
                                if (commute.openAccessibility) setAccessibilityMode(true);
                                setRequestedCommute({ ...commute });
                                setActivePage("map");
                            }}
                        />
                    </section>
                )}

                {activePage === "status" && (
                    <section className="app-page" aria-labelledby="status-title">
                        <header className="app-page__header">
                            <p className="app-eyebrow">PLAN AHEAD</p>
                            <h1 id="status-title">Service status</h1>
                            <p>Current disruptions and upcoming service changes.</p>
                        </header>

                        <ServiceStatus
                            key={statusRequest ? `${notificationClick}:${statusRequest.routeId ?? ""}:${statusRequest.tab}:${statusRequest.alertId ?? ""}` : "all"}
                            initialRouteId={statusRequest?.routeId}
                            initialTab={statusRequest?.tab}
                            onSignIn={() => setActivePage("settings")}
                            initialAlertId={statusRequest?.alertId}
                        />
                    </section>
                )}

                {activePage === "settings" && (
                    <section className="app-page" aria-labelledby="settings-title">
                        <header className="app-page__header">
                            <p className="app-eyebrow">PREFERENCES</p>
                            <h1 id="settings-title">Settings</h1>
                            <p>Manage your account and app preferences.</p>
                        </header>

                        <section className="app-panel">
                            <h2>Account</h2>
                            <Account />
                        </section>

                        <section className="app-panel">
                            <h2>About Greybox</h2>
                            <p>
                                Subway information for your everyday NYC commute.
                                Arrival times are estimates and may change.
                            </p>
                        </section>
                    </section>
                )}
            </main>
        </div>
    );
}

createRoot(document.getElementById("root")).render(<AccountProvider><ServiceAlertsProvider><App /></ServiceAlertsProvider></AccountProvider>);
