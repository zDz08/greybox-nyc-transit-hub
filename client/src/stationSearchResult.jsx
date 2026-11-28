import React from "react";
import { LineBadge } from "./lineBadge.jsx";
import "./stationSearchResult.css";

export default function StationSearchResult({ name, routeIds }) {
    return (
        <span className="station-search-result">
            <span className="station-search-result__name">{name}</span>
            {routeIds.map(routeId => <LineBadge key={routeId} id={routeId} />)}
        </span>
    );
}
