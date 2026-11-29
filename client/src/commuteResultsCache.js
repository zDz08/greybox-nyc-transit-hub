// Persist only the last successful calculation for each saved commute.
const prefix = "greybox:commute-results:v1:";
const memory = new Map();
const initialized = new Set();
// Card navigation survives page switches, but ends when the app is closed or reloaded.
const cardViews = new Map();
const collapsedCard = { open: false, selectedId: null };

function persist(uid) {
    try {
        const entries = [...memory.get(uid)];
        if (entries.length) localStorage.setItem(prefix + uid, JSON.stringify(entries));
        else localStorage.removeItem(prefix + uid);
    } catch {
        // In private or quota-limited storage, keep the in-memory results.
    }
}

function forUser(uid) {
    if (!initialized.has(uid)) {
        initialized.add(uid);
        let entries = new Map();
        try {
            if (performance.getEntriesByType("navigation")[0]?.type === "reload") {
                localStorage.removeItem(prefix + uid);
            } else {
                entries = new Map(JSON.parse(localStorage.getItem(prefix + uid) || "[]"));
            }
        } catch {
            // An unreadable snapshot is treated as an empty cache.
        }
        memory.set(uid, entries);
    }
    return memory.get(uid);
}

export function initResults(uid) {
    forUser(uid);
}

export function readResults(uid, id) {
    return forUser(uid).get(id);
}

export function writeResults(uid, id, snapshot) {
    forUser(uid).set(id, snapshot);
    persist(uid);
}

export function readCardView(uid, id) {
    return cardViews.get(uid)?.get(id) ?? collapsedCard;
}

export function writeCardView(uid, id, view) {
    if (!view.open) {
        cardViews.get(uid)?.delete(id);
        return;
    }
    if (!cardViews.has(uid)) cardViews.set(uid, new Map());
    cardViews.get(uid).set(id, view);
}

export function forgetResults(uid, id) {
    cardViews.get(uid)?.delete(id);
    forUser(uid).delete(id);
    persist(uid);
}

export function clearUserResults(uid) {
    cardViews.delete(uid);
    forUser(uid).clear();
    persist(uid);
}
