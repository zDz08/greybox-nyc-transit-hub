import React, { useId, useRef, useState } from "react";
import { LineBadge } from "./savedTransitUi.jsx";
import { matchingStations } from "./stationSearch.js";

export default function SavedStationField({ title, catalog, selected, onSelect }) {
    const [query, setQuery] = useState("");
    const [open, setOpen] = useState(false);
    const id = useId();
    const input = useRef(null);
    const results = useRef(null);
    const value = selected?.name ?? query;
    const visible = open && Boolean(value.trim());
    const matches = visible ? matchingStations(catalog, value, station => station.name) : [];

    return (
        <div className="saved-station-field"
            onBlur={event => {
                if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false);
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
                    <div className="station-search__results-header">Matching Stations ({matches.length})</div>
                    {!matches.length && <p>No stations found.</p>}
                    {matches.map(station => (
                        <button className="saved-station-result" key={station.id} type="button" onClick={() => {
                            onSelect(station);
                            setQuery(station.name);
                            input.current.focus();
                            setOpen(false);
                        }}>
                            <span>{station.name}</span>
                            {station.routes.map(routeId => (
                                <LineBadge key={routeId} id={routeId} />
                            ))}
                        </button>
                    ))}
                </div>
            )}
        </div>
    );
}
