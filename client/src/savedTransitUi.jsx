import React from "react";
import { getRouteStyle } from "./routeColors.js";

export function LineBadge({ id }) {
    const style = getRouteStyle(id);
    if (["#009952", "#EB6800", "#799534", "#7C858C"].includes(style["--route-color"])) {
        style["--route-text-color"] = "#090c10";
    }
    return (
        <span className="saved-line" role="img" aria-label={`Line ${id}`} style={style}>
            {id}
        </span>
    );
}

const paths = {
    route: "M6 7a2 2 0 1 0 0-4 2 2 0 0 0 0 4Zm12 14a2 2 0 1 0 0-4 2 2 0 0 0 0 4ZM6 7v5h12v5",
    add: "M12 5v14M5 12h14",
    close: "m6 6 12 12M18 6 6 18",
    refresh: "M20 7v5h-5M19.4 11a7.5 7.5 0 1 0-2 6.5",
    trash: "M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 10v7m4-7v7",
    arrow: "M4 12h15m-6-6 6 6-6 6",
    back: "M20 12H5m6-6-6 6 6 6",
    down: "m6 9 6 6 6-6",
    up: "m6 15 6-6 6 6",
    pin: "M19 10c0 5-7 11-7 11S5 15 5 10a7 7 0 1 1 14 0ZM14 10a2 2 0 1 1-4 0 2 2 0 0 1 4 0Z",
    alert: "M12 3 2 20h20L12 3Zm0 6v5m0 3v.1",
};

export function SavedIcon({ name }) {
    return (
        <svg
            aria-hidden="true"
            focusable="false"
            width="18"
            height="18"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.8"
            strokeLinecap="round"
            strokeLinejoin="round"
        >
            <path d={paths[name]} />
        </svg>
    );
}

export function SavedCard({
    marker,
    title,
    subtitle,
    action,
    onAction,
    actionRef,
    expanded,
    removeLabel,
    onRemove,
    busy,
    children,
}) {
    return (
        <li className="app-panel saved-card">
            <div className="saved-card__heading">
                <span className="saved-card__marker">{marker}</span>
                <div className="saved-card__text">
                    <h2>{title}</h2>
                    <p>{subtitle}</p>
                </div>
                <button
                    className="saved-card__remove"
                    type="button"
                    aria-label={removeLabel}
                    title={removeLabel}
                    disabled={busy}
                    onClick={onRemove}
                >
                    <SavedIcon name="trash" />
                </button>
                <button
                    ref={actionRef}
                    className="saved-card__action"
                    type="button"
                    aria-expanded={expanded}
                    onClick={onAction}
                >
                    {action}
                </button>
            </div>
            {children}
        </li>
    );
}
