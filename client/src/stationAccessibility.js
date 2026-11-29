export const ADA_LABELS = {
    "fully-accessible": "Fully accessible",
    "partially-accessible": "Partially accessible",
    "not-accessible": "Not accessible",
    unknown: "ADA status unknown",
};

export function isAdaStepFree(accessibility) {
    return accessibility?.adaStatus === "fully-accessible" ||
        accessibility?.adaStatus === "partially-accessible";
}

export function stationAccessibilityLabels(accessibility, showAdaStatus) {
    const status = accessibility?.adaStatus;
    return [
        showAdaStatus && (ADA_LABELS[status] ?? status ?? "Accessibility status unavailable"),
        accessibility?.outageFeedAvailable === false
            ? "Status unavailable"
            : accessibility?.hasOutage && "Outage",
    ].filter(Boolean);
}
