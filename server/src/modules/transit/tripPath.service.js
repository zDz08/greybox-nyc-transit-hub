import { readFile } from "node:fs/promises";
import { getTripSchedules } from "./tripSchedule.js";

const shapesUrl = new URL(
    "../../../data/generated/route-shapes.geojson",
    import.meta.url
);

let indexPromise = null;

async function loadIndex() {
    if (!indexPromise) {
        indexPromise = Promise.all([
            readFile(shapesUrl, "utf8"),
            getTripSchedules(),
        ])
            .then(([text, trips]) => {
                const collection = JSON.parse(text);
                const patterns = new Map();

                for (const trip of trips) {
                    const stopIds = trip.stops.map(
                        (stop) => stop.stopId
                    );

                    const key = JSON.stringify([
                        trip.routeId,
                        trip.shapeId,
                        stopIds,
                    ]);

                    patterns.set(key, {
                        routeId: trip.routeId,
                        shapeId: trip.shapeId,
                        stopIds,
                    });
                }

                const featuresByKey = new Map();
                for (const feature of collection.features) {
                    const { routeId, shapeId } = feature.properties;
                    const key = JSON.stringify([routeId, shapeId]);
                    if (!featuresByKey.has(key)) featuresByKey.set(key, []);
                    featuresByKey.get(key).push(feature);
                }
                const byPlatform = new Map();
                for (const pattern of patterns.values()) {
                    for (const id of new Set(pattern.stopIds)) {
                        if (!byPlatform.has(id)) byPlatform.set(id, []);
                        byPlatform.get(id).push(pattern);
                    }
                }
                return {
                    featuresByKey, byPlatform, segmentCache: new Map(),
                    patterns: [...patterns.values()],
                    features: collection.features,
                };
            })
            .catch((error) => {
                indexPromise = null;
                throw error;
            });
    }

    return indexPromise;
}

function containsStopsInOrder(stopIds, remainingStops) {
    let next = 0;

    for (const stopId of stopIds) {
        if (stopId === remainingStops[next]?.stopId) {
            next++;
        }
    }

    return next === remainingStops.length;
}

function projectOntoLine(point, coordinates) {
    let best = null;

    const scaleX =
        111320 * Math.cos(point[1] * Math.PI / 180);
    const scaleY = 111320;

    for (let index = 0; index < coordinates.length - 1; index++) {
        const start = coordinates[index];
        const end = coordinates[index + 1];

        const dx = (end[0] - start[0]) * scaleX;
        const dy = (end[1] - start[1]) * scaleY;
        const px = (point[0] - start[0]) * scaleX;
        const py = (point[1] - start[1]) * scaleY;

        const lengthSquared = dx * dx + dy * dy;

        const fraction = Math.max(
            0,
            Math.min(
                1,
                lengthSquared === 0
                    ? 0
                    : (px * dx + py * dy) / lengthSquared
            )
        );

        const distance = Math.hypot(
            px - fraction * dx,
            py - fraction * dy
        );

        if (!best || distance < best.distance) {
            best = {
                distance,
                position: index + fraction,
                coordinate: [
                    start[0] + fraction * (end[0] - start[0]),
                    start[1] + fraction * (end[1] - start[1]),
                ],
            };
        }
    }

    return best;
}

function clipShape(feature, remainingStops) {
    if (feature.geometry?.type !== "LineString") return null;

    const coordinates = feature.geometry.coordinates;

    if (coordinates.length < 2) return null;

    const positions = remainingStops.map((stop) =>
        projectOntoLine(stop.coordinates, coordinates)
    );

    const invalid = positions.some(
        (position, index) =>
            !position ||
            position.distance > 150 ||
            (
                index > 0 &&
                position.position < positions[index - 1].position
            )
    );

    if (invalid) return null;

    const first = positions[0];
    const last = positions.at(-1);

    if (last.position <= first.position) return null;

    return [
        first.coordinate,
        ...coordinates.slice(
            Math.floor(first.position) + 1,
            Math.ceil(last.position)
        ),
        last.coordinate,
    ];
}

// Compare the directed polyline, not how densely it was sampled. This
// tolerance is only for coordinate arithmetic (well below a millimeter).
function pathSignature(coordinates) {
    const points = [];
    const epsilon = 1e-10;

    for (const point of coordinates) {
        const previous = points.at(-1);
        if (previous && previous[0] === point[0] && previous[1] === point[1]) continue;

        while (points.length >= 2) {
            const [ax, ay] = points.at(-2);
            const [bx, by] = points.at(-1);
            const dx = point[0] - ax;
            const dy = point[1] - ay;
            const length = Math.hypot(dx, dy);
            if (length === 0) break;

            const along = (bx - ax) * dx + (by - ay) * dy;
            const cross = (bx - ax) * dy - (by - ay) * dx;
            // Keep reversals, including a turn back along the same track.
            if (along < 0 || along > dx * dx + dy * dy || Math.abs(cross) > epsilon * length) {
                break;
            }
            points.pop();
        }

        points.push(point);
    }

    return JSON.stringify(points.map(([x, y]) => [x.toFixed(10), y.toFixed(10)]));
}

function hasPosition(stop) {
    return stop?.stopId && Array.isArray(stop.coordinates) && stop.coordinates.length === 2 &&
        stop.coordinates.every(Number.isFinite);
}

// Compare at every vertex of both polylines at equal fractional distance.
// Between consecutive samples both paths are linear, so a branch cannot hide
// between samples. Two metres allows small differences in GTFS digitization.
function sameCorridor(a, b) {
    const sx = 111320 * Math.cos(a[0][1] * Math.PI / 180);
    const distance = (p, q) => Math.hypot((p[0] - q[0]) * sx, (p[1] - q[1]) * 111320);
    function profile(points) {
        const lengths = [0];
        for (let i = 1; i < points.length; i++) lengths.push(lengths[i - 1] + distance(points[i - 1], points[i]));
        const total = lengths.at(-1);
        return { points, total, fractions: lengths.map((n) => n / total), i: 0 };
    }
    const x = profile(a), y = profile(b);
    if (!(x.total > 0 && y.total > 0) || Math.abs(x.total - y.total) > 2) return false;
    function sample(p, t) {
        while (p.i + 1 < p.points.length && p.fractions[p.i + 1] <= t) p.i++;
        const start = p.points[p.i], end = p.points[p.i + 1];
        if (!end) return start;
        const k = (t - p.fractions[p.i]) / (p.fractions[p.i + 1] - p.fractions[p.i]);
        return start.map((v, j) => v + k * (end[j] - v));
    }
    return [...x.fractions, ...y.fractions].sort((m, n) => m - n)
        .every((t) => distance(sample(x, t), sample(y, t)) <= 2);
}

// Use actual directed schedule patterns, never station names or straight connectors.
function uniqueSegment(index, from, to, adjacentOnly) {
    const key = JSON.stringify([from.stopId, from.coordinates, to.stopId, to.coordinates, adjacentOnly]);
    if (index.segmentCache.has(key)) return index.segmentCache.get(key);
    const candidates = new Set();
    for (const pattern of index.byPlatform.get(from.stopId) ?? []) {
        const ids = pattern.stopIds;
        const start = ids.indexOf(from.stopId);
        const end = ids.indexOf(to.stopId, start + 1);
        // Nearest-point projection cannot identify which visit to a repeated platform is intended.
        if (end < 0 || ids.lastIndexOf(from.stopId) !== start || ids.indexOf(to.stopId) !== end ||
            ids.lastIndexOf(to.stopId) !== end || (adjacentOnly && end !== start + 1)) continue;
        const shapeKey = JSON.stringify([pattern.routeId, pattern.shapeId]);
        for (const feature of index.featuresByKey.get(shapeKey) ?? []) candidates.add(feature);
    }

    let result = null;
    let signature;
    for (const feature of candidates) {
        const segment = clipShape(feature, [from, to]);
        if (!segment) continue;
        const next = pathSignature(segment);
        if (signature !== undefined && signature !== next && !sameCorridor(result, segment)) {
            result = null;
            break;
        }
        if (!result) signature = next;
        if (!result) result = segment;
    }
    if (index.segmentCache.size >= 4096) index.segmentCache.delete(index.segmentCache.keys().next().value);
    index.segmentCache.set(key, result);
    return result;
}

function reconstruct(index, stops, reason) {
    const parts = [];
    let previous = -1;
    let usesStraightSegments = false;
    const complete = hasPosition(stops[0]) && hasPosition(stops.at(-1));
    for (let i = 0; i < stops.length; i++) {
        if (!hasPosition(stops[i])) continue;
        if (previous !== -1) {
            const from = stops[previous];
            const to = stops[i];
            const segment = index && uniqueSegment(index, from, to, i !== previous + 1);
            if (!segment) usesStraightSegments = true;
            parts.push(segment ?? [from.coordinates, to.coordinates]);
        }
        previous = i;
    }
    if (!parts.length) return { status: "unavailable", reason };
    return {
        status: complete ? "matched" : "partial",
        source: "inferred-from-reported-stops",
        usesStraightSegments,
        geometry: { type: "MultiLineString", coordinates: parts },
    };
}

export async function getTripPath(routeId, remainingStops, tripId = null) {
    if (!Array.isArray(remainingStops) || remainingStops.length === 0) {
        return { status: "unavailable", reason: "no-stops" };
    }

    if (remainingStops.length === 1) {
        return { status: "single-stop", geometry: null };
    }

    let index;
    try {
        index = await loadIndex();
    } catch (error) {
        console.error("Could not load scheduled track geometry:", error);
        return reconstruct(null, remainingStops, "path-data-unavailable");
    }
    if (!remainingStops.every(hasPosition)) {
        return reconstruct(index, remainingStops, "missing-stop-coordinates");
    }

    const shapeIds = new Set(
        index.patterns
            .filter(
                (pattern) =>
                    pattern.routeId === routeId &&
                    containsStopsInOrder(
                        pattern.stopIds,
                        remainingStops
                    )
            )
            .map((pattern) => pattern.shapeId)
    );

    const preferredShapeId =
        typeof tripId === "string"
            ? tripId.slice(tripId.lastIndexOf("_") + 1)
            : null;

    const paths = new Map();

    for (const feature of index.features) {
        if (
            feature.properties.routeId !== routeId ||
            !shapeIds.has(feature.properties.shapeId)
        ) {
            continue;
        }

        const coordinates = clipShape(feature, remainingStops);

        if (!coordinates) continue;

        if (feature.properties.shapeId === preferredShapeId) {
            return {
                status: "matched",
                source: "static-shape-matched-to-realtime-stops",
                shapeId: feature.properties.shapeId,
                color: feature.properties.color,
                geometry: {
                    type: "LineString",
                    coordinates,
                },
            };
        }

        const signature = pathSignature(coordinates);

        if (!paths.has(signature)) {
            paths.set(signature, {
                coordinates,
                shapeId: feature.properties.shapeId,
                color: feature.properties.color,
            });
        }
    }

    if (!paths.size) return reconstruct(index, remainingStops, "no-matching-shape");

    if (paths.size > 1) {
        return reconstruct(index, remainingStops, "ambiguous-shapes");
    }

    const path = [...paths.values()][0];

    return {
        status: "matched",
        source: "static-shape-matched-to-realtime-stops",
        shapeId: path.shapeId,
        color: path.color,
        geometry: {
            type: "LineString",
            coordinates: path.coordinates,
        },
    };
}