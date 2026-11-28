import React from "react";
import { getRouteStyle } from "./routeColors.js";
import "./lineBadge.css";

export function LineBadge({ id }) {
    const style = getRouteStyle(id);
    if (["#009952", "#EB6800", "#799534", "#7C858C"].includes(style["--route-color"])) {
        style["--route-text-color"] = "#090c10";
    }
    return (
        <span className="transit-line-badge" role="img" aria-label={`Line ${id}`} style={style}>
            {id}
        </span>
    );
}
