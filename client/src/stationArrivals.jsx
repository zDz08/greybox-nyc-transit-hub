import { useEffect, useState } from "react";
import SaveCommute from "./saveCommute.jsx";
import { AccessibilityPage, StationInfoLinks } from "./stationInfoLinks.jsx";
import { useServiceAlerts } from "./serviceAlertsContext.jsx";

function getDirectionLabel(stopId, labels, destinationLabels) {
    const destinations = destinationLabels?.[stopId];

    if (Array.isArray(destinations) && destinations.length > 0) {
        return `${destinations.join(" / ")}`;
    }

    const direction = stopId.slice(-1);

    if (direction === "N") {
        return labels?.N || "Northbound";
    }

    if (direction === "S") {
        return labels?.S || "Southbound";
    }

    return `Platform ${stopId}`;
}

function getMinutes(arrival, now) {
    return Math.max(
        0,
        Math.floor((Date.parse(arrival.predictedAt) - now) / 60000)
    );
}

export default function StationArrivals({
    stationId,
    stationName,
    routeId,
    directionLabels,
    destinationLabels,
    refreshRef,
    initialStopId,
    onSignIn,
    stationDetails,
    accessibilityEnabled,
    accessibility,
    onOpenAlerts,
    selectionKey,
    onTripSelectionChange,
}) {
    const [result, setResult] = useState(null);
    const [error, setError] = useState("");
    const [selectedStopId, setSelectedStopId] = useState(
        initialStopId ?? null
    );
    const [selectedArrivalId, setSelectedArrivalId] = useState(null);
    const [now, setNow] = useState(Date.now());
    const [showAccessibility, setShowAccessibility] = useState(false);
    const { result: alertsResult } = useServiceAlerts();

    useEffect(() => {
        if (!accessibilityEnabled) setShowAccessibility(false);
    }, [accessibilityEnabled]);

    useEffect(() => {
        setSelectedStopId(initialStopId ?? null);
        setSelectedArrivalId(null);
    }, [initialStopId]);

    useEffect(() => {
        let disposed = false;
        let pending = false;
        let controller;

        async function refreshArrivals() {
            if (disposed || pending) return;

            pending = true;
            controller = new AbortController();

            const timeout = setTimeout(() => controller.abort(), 15000);

            try {
                const response = await fetch(
                    `/api/transit/stations/${encodeURIComponent(stationId)}` +
                    `/arrivals?routeId=${encodeURIComponent(routeId)}`,
                    {
                        signal: controller.signal,
                        cache: "no-store",
                    }
                );

                if (!response.ok) {
                    throw new Error(
                        `Arrivals request failed: HTTP ${response.status}`
                    );
                }

                const payload = await response.json();

                if (
                    payload.data?.stationId !== stationId ||
                    payload.data?.routeId !== routeId ||
                    !Array.isArray(payload.data?.directions) ||
                    !Number.isFinite(Date.parse(payload.meta?.feedUpdatedAt))
                ) {
                    throw new Error("Invalid arrivals response");
                }

                if (disposed) return;

                setResult(payload);
                setError("");
                setNow(Date.now());

            } catch (requestError) {
                if (disposed) return;

                console.error("Could not load arrivals:", requestError);
                setError("Realtime predictions are temporarily unavailable.");
            } finally {
                clearTimeout(timeout);
                pending = false;
            }
        }

        refreshRef.current = refreshArrivals;
        void refreshArrivals();

        return () => {
            disposed = true;
            controller?.abort();

            if (refreshRef.current === refreshArrivals) {
                refreshRef.current = null;
            }
        };
    }, [stationId, routeId, refreshRef]);

    useEffect(() => {
        const timer = setInterval(() => {
            setNow(Date.now());
        }, 1000);

        return () => clearInterval(timer);
    }, []);

    const feedAge = result
        ? now - Date.parse(result.meta.feedUpdatedAt)
        : null;

    const stale =
        feedAge !== null &&
        (feedAge > 120000 || feedAge < -60000);
    
    const directions = result?.data.directions ?? [
        { stopId: `${stationId}N`, arrivals: [] },
        { stopId: `${stationId}S`, arrivals: [] },
    ];

    const canShowPredictions = Boolean(result) && !error && !stale;

    function upcomingArrivals(direction) {
        if (!canShowPredictions) return [];

        return (direction?.arrivals ?? []).filter(
            (arrival) => Math.max(
                Date.parse(arrival.predictedAt),
                Date.parse(arrival.remainingStops?.[0]?.departureAt) || 0
            ) >= now
        );
    }

    const selectedDirection = directions.find(
        (direction) => direction.stopId === selectedStopId
    );

    const upcoming = upcomingArrivals(selectedDirection);

    const selectedArrival = upcoming.find(
        (arrival) => arrival.id === selectedArrivalId
    );

    useEffect(() => {
        onTripSelectionChange({
            selectionKey,
            selectedId: selectedArrivalId,
            arrival: selectedArrival ?? null,
        });
    }, [
        selectionKey,
        selectedArrivalId,
        selectedArrival,
        onTripSelectionChange,
    ]);

    const directionLabel = selectedStopId
        ? getDirectionLabel(
            selectedStopId,
            directionLabels,
            destinationLabels
        )
        : "";

    const activeDelayAlerts = (alertsResult?.data.alerts ?? []).filter(
        (alert) =>
            /^(delays?|expect delays)$/i.test(alert.type?.trim() ?? "") &&
            alert.activePeriods?.some(({ start, end }) =>
                (start == null || start * 1000 <= now) &&
                (end == null || now < end * 1000)
            )
    );

    const lineAlerts = (alertsResult?.data.alerts ?? []).filter((alert) =>
        alert.routeIds.includes(routeId)
    );
    const hasCurrentLineAlert = lineAlerts.some((alert) => alert.status === "current");

    function getTripDelayAlerts(arrival) {
        return activeDelayAlerts.filter((alert) =>
            alert.targets?.some((target) =>
                Boolean(target.tripId) &&
                target.tripId === arrival.tripId &&
                (!target.routeId || target.routeId === routeId) &&
                (!target.startDate || target.startDate === arrival.startDate) &&
                (!target.startTime || target.startTime === arrival.startTime) &&
                !target.stopId &&
                target.directionId == null &&
                target.routeType == null
            )
        );
    }

    const pageTitle = selectedArrivalId
        ? "Remaining stops"
        : selectedStopId
            ? "Upcoming trains"
            : "Train directions";

    function goBack() {
        if (selectedArrivalId) {
            setSelectedArrivalId(null);
        } else {
            setSelectedStopId(null);
        }
    }

    if (showAccessibility && accessibilityEnabled && selectedStopId === null) {
        return (
            <AccessibilityPage onBack={() => setShowAccessibility(false)}>
                {stationDetails}
            </AccessibilityPage>
        );
    }

    return (
        <section className="station-arrivals" aria-label={pageTitle}>
            <div className="station-arrivals__header">
                <div className="arrival-page__heading">
                    {selectedStopId && (
                        <button
                            type="button"
                            className="arrival-back"
                            onClick={goBack}
                            aria-label={
                                selectedArrivalId
                                    ? "Back to upcoming trains"
                                    : "Back to directions"
                            }
                        >
                            ←
                        </button>
                    )}
                    <strong>{pageTitle}</strong>
                </div>

                {selectedStopId && !selectedArrivalId ? (
                    <SaveCommute
                        key={`${stationId}:${routeId}:${selectedStopId}`}
                        onSignIn={onSignIn}
                        commute={{
                            id: `${stationId}:${routeId}:${selectedStopId}`,
                            stationId,
                            stationName,
                            routeId,
                            stopId: selectedStopId,
                            directionLabel,
                        }}
                    />
                ) : canShowPredictions && (
                    <span className="station-arrivals__live">Live estimates</span>
                )}
            </div>

            {!selectedStopId ? (
                <div className="direction-list">
                    {directions.map((direction) => {
                        const arrivals = upcomingArrivals(direction);
                        const first = arrivals[0];
                        const following = arrivals.slice(1, 3);

                        const detail = first
                            ? following.length > 0
                                ? `Then ${following
                                    .map((arrival) => getMinutes(arrival, now))
                                    .join(", ")} min`
                                : (first.eventType === "departure" ? "Next departure" : "Next arrival")
                            : canShowPredictions
                                ? "No predictions available"
                                : "\u00A0";

                        return (
                            <button
                                key={direction.stopId}
                                type="button"
                                className="direction-card"
                                onClick={() => {
                                    setSelectedStopId(direction.stopId);
                                    setSelectedArrivalId(null);
                                }}
                            >
                                <span
                                    className="direction-card__arrow"
                                    aria-hidden="true"
                                >
                                    →
                                </span>

                                <span className="direction-card__body">
                                    <strong>
                                        {getDirectionLabel(
                                            direction.stopId,
                                            directionLabels,
                                            destinationLabels
                                        )}
                                    </strong>
                                    <span className="direction-card__detail">
                                        {detail}
                                    </span>
                                </span>

                                <span className="direction-card__time">
                                    <strong>
                                        {first ? getMinutes(first, now) : "—"}
                                    </strong>
                                    {first && <span>min</span>}
                                </span>
                            </button>
                        );
                    })}
                </div>
            ) : !selectedArrivalId ? (
                <>
                    {(lineAlerts.length > 0 || canShowPredictions) && (
                        <div className="trip-list__status-row">
                            {lineAlerts.length > 0 && (
                                <button
                                    type="button"
                                    className="trip-alert-link"
                                    onClick={() =>
                                        onOpenAlerts(
                                            routeId,
                                            hasCurrentLineAlert ? "current" : "upcoming"
                                        )
                                    }
                                >
                                    <span className="trip-alert-link__icon" aria-hidden="true">⚠</span>
                                    <span>Alert</span>
                                    <span aria-hidden="true">›</span>
                                </button>
                            )}

                            {canShowPredictions && (
                                <span className="station-arrivals__live">Live estimates</span>
                            )}
                        </div>
                    )}
                    <div className="trip-list">
                        {upcoming.map((arrival) => {
                            const delayAlerts = getTripDelayAlerts(arrival);

                            return (
                                <div className="trip-list__entry" key={arrival.id}>
                            <button
                                type="button"
                                className="trip-row"
                                onClick={() => setSelectedArrivalId(arrival.id)}
                            >
                                <span className="trip-row__body">
                                    <strong>
                                        {arrival.destination?.name ??
                                            "Destination unavailable"}
                                    </strong>
                                    <span>
                                        {formatArrivalTime(arrival.predictedAt)}
                                        {" · "}
                                        {arrival.remainingStops?.filter((stop) => !stop.skipped).length ?? 0} stops
                                    </span>
                                </span>

                                <span className="trip-row__trailing">
                                    <span className="direction-card__time">
                                        <strong>{getMinutes(arrival, now)}</strong>
                                        <span>min</span>
                                    </span>

                                    <span className="trip-row__chevron" aria-hidden="true">›</span>
                                </span>
                            </button>
                                    {delayAlerts.map((alert) => (
                                        <button
                                            key={alert.id}
                                            type="button"
                                            className="trip-delay-notice"
                                            onClick={() => {
                                                const statusRoute = alert.routeIds.includes(routeId)
                                                    ? routeId
                                                    : "";
                                                onOpenAlerts(statusRoute, alert.status, alert.id);
                                            }}
                                        >
                                            {alert.type} <span aria-hidden="true">›</span>
                                        </button>
                                    ))}
                                </div>
                            );
                        })}
                    </div>

                    {canShowPredictions && upcoming.length === 0 && (
                        <p role="status" className="route-selection__note">
                            No upcoming predictions for this direction.
                        </p>
                    )}
                </>
            ) : selectedArrival ? (
                <>
                    <div className="trip-summary">
                        <strong>
                            {selectedArrival.destination?.name ??
                                "Destination unavailable"}
                        </strong>
                        <span>
                            {getMinutes(selectedArrival, now)} min
                            {" · "}
                            {formatArrivalTime(selectedArrival.predictedAt)}
                            {" at "}
                            {stationName}
                        </span>
                    </div>

                    {selectedArrival.path?.source === "inferred-from-reported-stops" &&
                        (!selectedArrival.path.usesStraightSegments || selectedArrival.path.status === "partial") && (
                            <p role="status" className="route-selection__note">
                                {!selectedArrival.path.usesStraightSegments &&
                                    "Map path estimated from reported stops and scheduled tracks."}
                                {selectedArrival.path.status === "partial" && " Endpoint coordinates are incomplete."}
                            </p>
                        )}

                    {selectedArrival.path?.status !== "partial" && selectedArrival.path?.status !== "matched" &&
                        selectedArrival.path?.status !== "single-stop" && (
                            <p role="status" className="route-selection__note">
                                Map path unavailable for this train. Its reported stops
                                are listed below.
                            </p>
                        )}

                    {selectedArrival.path?.status === "single-stop" && (
                        <p className="route-selection__note">
                            Only this station remains as a reported stop for this train.
                        </p>
                    )}

                    <ol className="trip-stops">
                        {(selectedArrival.remainingStops ?? []).map((stop, index) => {
                            return (
                                <li
                                    key={`${stop.stopId ?? "unknown"}:${index}`}
                                >
                                    <span className="trip-stops__number">
                                        {index + 1}
                                    </span>

                                    <span className="trip-stops__name">
                                        {stop.name ?? `Unknown stop (${stop.stopId ?? "—"})`}

                                        {index === 0 && <small>Selected station</small>}
                                    </span>

                                    <span className="trip-stops__time">
                                        {stop.skipped === true ? (
                                            <strong className="trip-stops__skipped">Skipped</strong>
                                        ) : (
                                            formatArrivalTime(stop.arrivalAt ?? stop.departureAt)
                                        )}
                                    </span>
                                </li>
                            );
                        })}
                    </ol>
                </>
            ) : (
                <p role="status" className="route-selection__note">
                    {canShowPredictions
                        ? "This train is no longer in the current predictions. Go back to choose another train."
                        : "This train's predictions are temporarily unavailable."}
                </p>
            )}

            {(error || stale) && (
                <p role="status" className="route-selection__note">
                    {error
                        ? "Realtime predictions unavailable."
                        : "Predictions outdated."}
                </p>
            )}

            {!selectedStopId && result && directions.length === 0 && (
                <p className="route-selection__note">
                    No direction information available.
                </p>
            )}

            {result && (
                <p className="route-selection__note">
                    Updated {formatArrivalTime(result.meta.feedUpdatedAt)}
                    {" EST"}
                </p>
            )}
            {selectedStopId === null && (
                <StationInfoLinks
                    routeId={routeId}
                    onOpenAlerts={onOpenAlerts}
                    accessibilityEnabled={accessibilityEnabled}
                    accessibility={accessibility}
                    onAccessibility={() => setShowAccessibility(true)}
                />
            )}
        </section>
    );
}

function formatArrivalTime(value) {
    if (!value) return "—";

    const date = new Date(value);

    if (Number.isNaN(date.getTime())) return "—";

    return date.toLocaleTimeString("en-US", {
        timeZone: "America/New_York",
        hour: "numeric",
        minute: "2-digit",
    });
}
