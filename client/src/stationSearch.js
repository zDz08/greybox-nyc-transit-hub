// Preserve catalog order and station identity, including duplicate station names.
export function matchingStations(stations, query, nameOf, include = () => true) {
    const term = query.trim().toLowerCase();
    return stations.filter(station => nameOf(station).toLowerCase().includes(term) && include(station));
}
