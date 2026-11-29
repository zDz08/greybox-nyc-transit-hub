import React from "react";
import { useAccount } from "./accountContext.jsx";
import { LineBadge } from "./lineBadge.jsx";
import { SavedCard, SavedIcon } from "./savedTransitUi.jsx";

import { CommutePlanner, SavedItinerary } from "./commutePlanner.jsx";

export default function SavedCommutes({
    onOpen, onSignIn, onExplore, onOpenAlerts, stations, accessibilityMode, adaOnly,
}) {
    const { session, mutation, reloadProfile, changeSavedCommute } = useAccount();

    if (session.status === "loading") return <p role="status">Loading saved commutes…</p>;
    if (!session.user) {
        return (
            <div className="app-panel app-empty">
                <p>Sign in to save your regular stations and directions.</p>
                <button type="button" className="app-primary" onClick={onSignIn}>
                    Go to account
                </button>
            </div>
        );
    }
    if (session.status === "error") {
        return (
            <div className="app-panel">
                <p role="alert">Could not load your saved commutes.</p>
                <button type="button" className="app-primary" onClick={reloadProfile}>
                    Retry
                </button>
            </div>
        );
    }

    const { savedCommutes: commutes, savedCommuteLimit: limit } = session.profile;
    const atLimit = commutes.length >= limit;
    return (
        <>
            <CommutePlanner
                key={session.user.uid}
                stations={stations}
                accessibilityMode={accessibilityMode}
                adaOnly={adaOnly}
            />
            {commutes.length >= limit - 5 && (
                <p>
                    {atLimit
                        ? `Saved limit reached (${limit}). Remove an item to save another.`
                        : `${commutes.length} of ${limit} items saved.`}
                </p>
            )}
            {mutation.error && <p role="alert">{mutation.error}</p>}
            {commutes.length === 0 ? (
                <div className="app-panel app-empty">
                    <h2>Your saved trips start here</h2>
                    <p>Add a commute above, or save a direction from the map.</p>
                    <button type="button" className="app-primary" onClick={onExplore}>
                        Explore the map
                    </button>
                </div>
            ) : (
                <ul className="saved-commutes">
                    {commutes.map((commute) =>
                        commute.origin || commute.legs?.length ? (
                            <SavedItinerary
                                key={commute.id}
                                plan={commute}
                                onOpen={onOpen}
                                onOpenAlerts={onOpenAlerts}
                            />
                        ) : (
                            <SavedCard
                                key={commute.id}
                                marker={<LineBadge id={commute.routeId} />}
                                title={commute.stationName}
                                subtitle={commute.directionLabel}
                                action={
                                    <>
                                        <SavedIcon name="pin" /> View on map
                                    </>
                                }
                                onAction={() => onOpen(commute)}
                                removeLabel={`Remove ${commute.stationName}, line ${commute.routeId}, ${commute.directionLabel}`}
                                busy={mutation.busy}
                                onRemove={() => void changeSavedCommute(commute, true)}
                            />
                        ),
                    )}
                </ul>
            )}
        </>
    );
}
