# Project review before notification work

Initially reviewed GitHub main `8f6b391` on November 28, 2026, then integrated the newer main `fcfd037` before preparing `feat/commute-notifications` for review.

## Compatibility with the latest teammate changes

Main added shared station search with line badges, accessibility settings shared between Map and Saved, saved card navigation state, unified 800px page widths, and centered account form controls. These updates are preserved. Notification navigation is added alongside the new shared station/accessibility state in `main.jsx`; notification CSS follows the shared page width and does not replace the account stylesheet.

Reminder preferences, subscriptions, and delivery jobs remain in separate collections. Accessibility-tagged saved commutes and existing user fields are preserved. Saved origin–destination pairs still require explicit line selection for notifications because their calculated route is not a fixed saved line.

## Latest team changes

PR #13 is now merged: Saved supports origin–destination commutes, scheduled earliest-arrival/fewest-transfer options, alternatives, redesigned cards, and a shared atomic 30-item account limit. Main also handles departure-only predictions and filters terminal-only arrivals. The earlier account UI refresh remains present.

The existing main features are still real project code/data, not a replacement demo. Checks against the running app returned station data, scheduled route shapes, real MTA arrival estimates, and three scheduled options for a Times Square → 23 St sample lookup. The matching `transfers.txt` was provisioned from the existing official GTFS archive after verifying `trips.txt` matched the installed release; it remains ignored runtime data.

## Remaining project issues

- Scheduled commute results are cached across normal reopenings without a time-based expiry. Users may see old departure/arrival times until they regenerate or reload.
- The route planner uses static schedules, not live delays/cancellations. The result UI should label that limitation prominently; notices currently remain separate.
- Fresh-clone and teammate handoff still require private Firebase/MongoDB configuration, Atlas network access, and matching GTFS runtime files. A GitHub clone alone is not a complete running environment.
- The production frontend bundle remains around 1.48 MB before gzip. Lazy-loading the map is a future improvement.
- Dependency audit reports one low and six moderate inherited issues in the Firebase/Google transitive dependency chain (fast-xml-parser, rimraf/glob/minimatch, google-gax/gaxios/gcp-metadata). No high/critical findings were reported. The new mail/push packages were not listed. Updating that chain is separate from this scoped feature; no blanket dependency fix was applied.
- Full deployment and live email inbox delivery are not established by local builds/tests. GitHub contains no SMTP sender configuration. A real sender and always-on backend remain deployment tasks.

## Notification feature verification

See `notifications.md` for setup and behavior. Tests use disposable local MongoDB, local Firebase Auth emulator for the existing account suite, a local SMTP receiver, and test push subscriptions. They do not send to real users. Browser preview verifies persistence and responsive layout in the real app. Actual browser permission/push-provider delivery and real SMTP inbox placement must be checked with the user and configured sender before calling cloud delivery verified.
