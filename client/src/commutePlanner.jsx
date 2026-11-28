import { LineBadge, SavedCard, SavedIcon } from "./savedTransitUi.jsx";
import { readResults, writeResults } from "./commuteResultsCache.js";
import React, { useEffect, useRef, useState } from "react";
import { useAccount } from "./accountContext.jsx";
import { useServiceAlerts } from "./serviceAlertsContext.jsx";
import "./commutePlanner.css";

const endpoint = "/api/transit/commute-planner";
const timeFormatter = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZoneName: "short",
});

function formatTime(value) {
    return timeFormatter.format(new Date(value));
}

async function readPlanner(query, signal) {
    const response = await fetch(endpoint + query, { signal, cache: "no-store" });
    const result = await response.json();
    if (!response.ok)
        throw new Error(result.error?.message ?? "Could not load the subway planner.");
    return result.data;
}

function transferLabel(count) {
    if (count === 0) return "Direct";
    return count === 1 ? "1 transfer" : `${count} transfers`;
}

function endpoints(commute) {
    return [
        commute.origin ?? commute.legs?.[0]?.board,
        commute.destination ?? commute.legs?.at(-1)?.exit,
    ];
}

export function CommutePlanner() {
    const { changeSavedCommute, mutation, session } = useAccount();
    const [open, setOpen] = useState(false);
    const [catalog, setCatalog] = useState(null);
    const [from, setFrom] = useState("");
    const [to, setTo] = useState("");
    const [error, setError] = useState("");

    useEffect(() => {
        if (!open) return;

        const controller = new AbortController();
        readPlanner("", controller.signal)
            .then((stations) => {
                if (!controller.signal.aborted) setCatalog(stations);
            })
            .catch((error) => {
                if (!controller.signal.aborted) setError(error.message);
            });

        return () => controller.abort();
    }, [open]);

    const label = (station) =>
        station.name + " (" + station.routes.join(", ") + ") · " + station.id;
    const start = catalog?.find((station) => label(station) === from);
    const end = catalog?.find((station) => label(station) === to);
    const atLimit = session.profile.savedCommutes.length >= session.profile.savedCommuteLimit;
    const canSave = start && end && start.id !== end.id;
    const alreadySaved =
        canSave &&
        session.profile.savedCommutes.some((commute) => {
            const [origin, destination] = endpoints(commute);
            return origin?.id === start.id && destination?.id === end.id;
        });

    async function saveStations(event) {
        event.preventDefault();
        if (!canSave || alreadySaved || atLimit) return;

        if (await changeSavedCommute({ id: `pair-${start.id}:${end.id}` })) {
            setFrom("");
            setTo("");
            setOpen(false);
        }
    }

    return (
        <section className="saved-builder">
            <div className="saved-toolbar">
                <h2 className="app-section-label">Your collection</h2>
                <button
                    className="app-primary"
                    type="button"
                    aria-expanded={open}
                    disabled={atLimit && !open}
                    onClick={() => {
                        if (open) {
                            setFrom("");
                            setTo("");
                        }
                        setError("");
                        setOpen(!open);
                    }}
                >
                    <SavedIcon name={open ? "close" : "add"} />{" "}
                    {open ? "Cancel" : "Add commute"}
                </button>
            </div>
            {open && error && <p role="alert">{error}</p>}
            {open && !error && !catalog && <p role="status">Loading stations…</p>}
            {open && catalog && (
                <form className="app-panel saved-form" onSubmit={saveStations}>
                    {[
                        ["From", from, setFrom],
                        ["To", to, setTo],
                    ].map(([title, value, update]) => (
                        <label key={title}>
                            {title}
                            <input
                                list="commute-stations"
                                placeholder="Choose a station"
                                value={value}
                                onChange={(event) => update(event.target.value)}
                            />
                            {(title === "From" ? start : end) && (
                                <span className="saved-line-chain">
                                    {(title === "From" ? start : end).routes.map((id) => (
                                        <LineBadge key={id} id={id} />
                                    ))}
                                </span>
                            )}
                        </label>
                    ))}
                    <datalist id="commute-stations">
                        {catalog.map((station) => (
                            <option value={label(station)} key={station.id} />
                        ))}
                    </datalist>
                    <button
                        type="submit"
                        className="app-primary"
                        disabled={!canSave || alreadySaved || mutation.busy || atLimit}
                    >
                        {alreadySaved ? "Already saved" : "Save commute"}
                    </button>
                </form>
            )}
        </section>
    );
}

export function SavedItinerary({ plan, onOpen, onOpenAlerts }) {
    const { session, changeSavedCommute, mutation } = useAccount();
    const uid = session.user.uid;
    const [origin, destination] = endpoints(plan);
    const [open, setOpen] = useState(false);
    const [snapshot, setSnapshot] = useState(() => readResults(uid, plan.id));
    const [selected, setSelected] = useState(null);
    const [error, setError] = useState("");
    const [loading, setLoading] = useState(false);
    const [refresh, setRefresh] = useState(false);
    const [retryToken, setRetryToken] = useState(0);
    const options = snapshot?.routes;
    const actionRef = useRef(null);
    const choicesRef = useRef(null);
    const returnFocusTo = useRef(null);

    useEffect(() => {
        if (selected) {
            actionRef.current?.focus();
        } else if (returnFocusTo.current) {
            const choices = choicesRef.current?.querySelectorAll("button");
            const previous = [...(choices ?? [])].find(
                (button) => button.dataset.routeOption === returnFocusTo.current,
            );
            (previous ?? actionRef.current)?.focus();
            returnFocusTo.current = null;
        }
    }, [selected]);

    useEffect(() => {
        if (!open) return;
        const cached = readResults(uid, plan.id);
        if (cached && !refresh) {
            setSnapshot(cached);
            setLoading(false);
            return;
        }

        const controller = new AbortController();
        const params = new URLSearchParams({ from: origin.id, to: destination.id });
        setLoading(true);
        const generatedAt = Date.now();
        readPlanner("?" + params, controller.signal)
            .then((routes) => {
                if (controller.signal.aborted) return;
                const next = { routes, generatedAt };
                writeResults(uid, plan.id, next);
                setSnapshot(next);
                setSelected(null);
                setRefresh(false);
                setLoading(false);
            })
            .catch((error) => {
                if (controller.signal.aborted) return;
                setError(error.message);
                setLoading(false);
            });

        return () => controller.abort();
    }, [open, origin.id, destination.id, uid, plan.id, refresh, retryToken]);

    return (
        <SavedCard
            marker={
                <span className="saved-trip-marker">
                    <SavedIcon name="route" />
                </span>
            }
            title={origin.name}
            subtitle={`To ${destination.name}`}
            action={
                selected ? (
                    <>
                        <SavedIcon name="back" /> Back to routes
                    </>
                ) : (
                    <>
                        <SavedIcon name={open ? "up" : "down"} />{" "}
                        {open ? "Hide routes" : "View routes"}
                    </>
                )
            }
            actionRef={actionRef}
            expanded={selected ? undefined : open}
            onAction={() => {
                if (selected) {
                    returnFocusTo.current = selected.id;
                    setSelected(null);
                    return;
                }
                setError("");
                setRefresh(false);
                setOpen(!open);
            }}
            removeLabel={`Remove commute from ${origin.name} to ${destination.name}`}
            busy={mutation.busy}
            onRemove={() => void changeSavedCommute(plan, true)}
        >
            {open && selected && (
                <>
                    <h3 className="saved-route-detail-title">{selected.labels.join(" · ")}</h3>
                    <ItineraryDetails
                        plan={selected}
                        onOpen={onOpen}
                        onOpenAlerts={onOpenAlerts}
                    />
                </>
            )}
            {open && !selected && (
                <>
                    {error && <p role="alert">{error}</p>}
                    {snapshot && (
                        <small className="saved-stamp">
                            Generated {formatTime(snapshot.generatedAt)}
                        </small>
                    )}
                    {loading && <p role="status">Finding routes…</p>}
                    {options?.length === 0 && (
                        <p>No scheduled trip arrives in the next 12 hours.</p>
                    )}
                    {(options || error) && (
                        <button
                            type="button"
                            className="saved-refresh"
                            disabled={loading}
                            onClick={() => {
                                setError("");
                                setRefresh(true);
                                setRetryToken((previous) => previous + 1);
                            }}
                        >
                            <SavedIcon name="refresh" />{" "}
                            {error ? "Try again" : "Regenerate routes"}
                        </button>
                    )}
                    <div className="saved-choices" ref={choicesRef}>
                        {options?.map((option) => (
                            <button
                                key={option.id}
                                type="button"
                                className="commute-choice"
                                data-route-option={option.id}
                                disabled={loading}
                                onClick={() => setSelected(option)}
                            >
                                <strong>{option.labels.join(" · ")}</strong>
                                <span className="saved-line-chain">
                                    {option.legs.map((leg, index) => (
                                        <React.Fragment key={index}>
                                            {index > 0 && <SavedIcon name="arrow" />}
                                            <LineBadge id={leg.routeId} />
                                        </React.Fragment>
                                    ))}
                                </span>
                                <small>
                                    Arrive {formatTime(option.arrivalAt)} ·{" "}
                                    {transferLabel(option.legs.length - 1)}
                                </small>
                            </button>
                        ))}
                    </div>
                </>
            )}
        </SavedCard>
    );
}

function ItineraryDetails({ plan, onOpen, onOpenAlerts }) {
    const { result, error } = useServiceAlerts();

    return (
        <>
            {plan.legs.map((leg, i) => {
                const mapSelection = {
                    stationId: leg.board.id,
                    stationName: leg.board.name,
                    routeId: leg.routeId,
                    stopId: leg.stopId,
                };
                const lineAlerts = (result?.data.alerts ?? []).filter((alert) =>
                    alert.routeIds.includes(leg.routeId),
                );
                const tab = lineAlerts.some((alert) => alert.status === "current")
                    ? "current"
                    : "upcoming";
                return (
                    <div key={i} className="commute-option">
                        <div className="saved-leg-head">
                            <LineBadge id={leg.routeId} />
                            <strong>Leg {i + 1}</strong>
                        </div>
                        <div className="saved-leg-stop">
                            <span>Board</span>
                            <strong>{leg.board.name}</strong>
                            <time dateTime={leg.departureAt}>
                                {formatTime(leg.departureAt)}
                            </time>
                        </div>
                        <div className="saved-leg-stop">
                            <span>Exit</span>
                            <strong>{leg.exit.name}</strong>
                            <time dateTime={leg.arrivalAt}>{formatTime(leg.arrivalAt)}</time>
                        </div>
                        <div className="saved-leg-actions">
                            <button
                                type="button"
                                className="app-primary"
                                onClick={() => onOpen(mapSelection)}
                            >
                                <SavedIcon name="pin" /> View boarding station
                            </button>
                            {lineAlerts.length > 0 && (
                                <button
                                    className="commute-notice"
                                    type="button"
                                    onClick={() => onOpenAlerts(leg.routeId, tab)}
                                >
                                    <SavedIcon name="alert" /> Service alerts
                                </button>
                            )}
                        </div>
                    </div>
                );
            })}
            {error && <small role="status">{error}</small>}
        </>
    );
}
