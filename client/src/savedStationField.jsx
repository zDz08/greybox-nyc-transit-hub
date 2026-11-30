import React, { useEffect, useId, useRef, useState } from "react";
import StationSearchResult from "./stationSearchResult.jsx";
import { isAdaStepFree, stationAccessibilityLabels } from "./stationAccessibility.js";
import { matchingStations } from "./stationSearch.js";

export default function SavedStationField({
    title, catalog, selected, onSelect, accessibilityMode, adaOnly,
}) {
    const [query, setQuery] = useState("");
    const [open, setOpen] = useState(false);
    const id = useId();
    const field = useRef(null);
    const input = useRef(null);
    const results = useRef(null);
    const value = selected?.name ?? query;
    const visible = open && (Boolean(value.trim()) || adaOnly);
    const matches = visible
        ? matchingStations(catalog, value, station => station.name,
            station => !adaOnly || isAdaStepFree(station.accessibility))
        : [];

    useEffect(() => {
        if (!open) return;
        function closeOutside(event) {
            if (!field.current?.contains(event.target)) setOpen(false);
        }
        document.addEventListener("pointerdown", closeOutside, true);
        return () => document.removeEventListener("pointerdown", closeOutside, true);
    }, [open]);

    return (
        <div className="saved-station-field" ref={field}
            onBlur={event => {
                if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) setOpen(false);
            }}
            onKeyDown={event => {
                if (event.key === "Escape" && open) {
                    event.preventDefault();
                    input.current.focus();
                    setOpen(false);
                }
            }}>
            <label htmlFor={id}>{title}</label>
            <input id={id} type="search" ref={input} autoComplete="off"
                placeholder="Search stations..." value={value}
                onFocus={() => setOpen(true)} onClick={() => setOpen(true)}
                onChange={event => {
                    setQuery(event.target.value);
                    onSelect(null);
                    setOpen(true);
                }}
                onKeyDown={event => {
                    if (event.key === "ArrowDown" && matches.length) {
                        event.preventDefault();
                        results.current.querySelector("button")?.focus();
                    }
                }}
            />
            {visible && (
                <div ref={results} className="station-search__results" role="region"
                    aria-label={title + " station results"}>
                    <div className="station-search__results-header">{adaOnly ? "ADA Step-Free Stations" : "Matching Stations"} ({matches.length})</div>
                    {!matches.length && <p>No stations found.</p>}
                    {matches.map(station => {
                        const labels = accessibilityMode
                            ? stationAccessibilityLabels(station.accessibility, true)
                            : [];
                        return (
                            <button key={station.id} type="button" onMouseDown={event => event.preventDefault()} onClick={() => {
                                onSelect(station);
                                setQuery(station.name);
                                input.current.focus();
                                setOpen(false);
                            }}>
                                <StationSearchResult name={station.name} routeIds={station.routes} />
                                {labels.length > 0 && (
                                    <span className="station-search__accessibility">{labels.join(" · ")}</span>
                                )}
                            </button>
                        );
                    })}
                </div>
            )}
        </div>
    );
}
