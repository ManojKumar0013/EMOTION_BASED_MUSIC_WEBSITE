# NexTune project upgrade prompt

Copy the text below into a coding agent with access to the repository.

---

Work on `ManojKumar0013/EMOTION_BASED_MUSIC_WEBSITE`. Upgrade the current NexTune music player end to end. Inspect the default branch, open pull requests and deployment configuration before editing. Record the base commit and reuse work already merged or in review. Keep the static guest player functional and the full Node.js 24 / SQLite edition runnable with `npm start`.

## Start with evidence

Trace a new visitor through signup, login, first playback, saving a favourite, building a playlist, returning on another device and signing out. Trace an operator through granting admin, maintaining a song and reading feedback. Inspect the actual HTML, CSS, browser events, API handlers, SQL, tests and hosting behavior. For each finding record the location, affected user, triggering condition, consequence and a regression test. Distinguish a confirmed defect, a missing product feature, an unverified risk and an existing fix. Use local fixtures and defensive code review.

## Gaps observed in the reviewed version

Recheck each item against the current checkout, then implement the applicable fixes in priority order.

1. **Account lifecycle.** Signup uses email as a login name. Ownership verification and forgotten-password recovery have no delivery flow. Design both for the server edition. Use an explicitly configured mail transport, short-lived single-use tokens stored as digests, generic public recovery responses and session invalidation after reset. Test delivery failure, resend, expiration, reuse and simultaneous requests with a local mail adapter. Document what an operator must configure before enabling public delivery. Plan a migration for existing accounts that preserves their libraries.
2. **Account navigation and feedback.** Earlier versions hid signup and login inside the profile menu and a CSS rule hid error messages. Check whether the dedicated account-page change has landed. Verify direct entry, links on the home page, refresh, Back, password-manager autofill, validation and visible server errors. Test failed identity checks, blocked cookies, temporary backend outages and static hosting under a repository subpath.
3. **Authentication throttling and deployment.** The current in-memory counter is keyed by the direct network peer. Behind a reverse proxy many listeners can share a bucket, and a restart clears it. Design limits for the actual deployment topology, define which proxies may supply client identity, bound stored counters, and return actionable retry timing. Verify ordinary users behind a shared address can still sign in. Check cookie attributes, request-origin checks, role-change revocation and expiry using the production proxy configuration.
4. **Account data controls.** Audit which personal records are stored in SQLite, browser storage and backups. Add an authenticated account export, a way to erase listening history and a confirmed account-deletion flow with recent reauthentication. Specify the treatment of feedback and backups. Exercise isolation between two accounts, cancellation and partial failure using disposable test data.
5. **Large libraries and catalogue growth.** The session response includes the full account library and every custom track. Successful library changes also return the full library. The admin overview pages users and feedback but still loads the complete custom-song list. Measure response sizes and request times with realistic fixtures. Add bounded reads or smaller mutation responses where measurements justify them. Preserve older data, playlist conflict handling, stable pagination, counts and ordering.
6. **Retries and simultaneous changes.** A play or mood update committed just before a lost response can be counted twice if retried. Trace writes through interrupted connections, multiple tabs and devices. Add idempotency where needed, including an explicit expiration policy for request identifiers. Verify that an old edit cannot undo a later deletion, and that saving a conflicting mix as a copy preserves both versions. Check concurrent custom-song edits separately.
7. **Reliability of third-party music.** Verify the Jamendo filters used for mood, genre, lyrics language and speed against the documented API. Test empty pages, rate limits, invalid artwork, expired streams, metadata refresh, search cancellation and tracks removed from the catalogue. Verify that player status, queue position, favourite state and recent history still describe the track actually playing. Use fixtures for CI and report live checks separately.
8. **Hosting and operations.** Test static hosting in a subdirectory and full hosting behind HTTPS with a persistent volume. Exercise a SQLite backup and restore on a disposable database. Check migrations, database file permissions, startup errors, dependency versions and CI permissions. Keep operational logs useful without recording passwords, session cookies, recovery tokens or music-service credentials. Record any deployment or provider setup that requires an owner decision.

## Behaviors to preserve and test again

Earlier changes introduced server-side roles, salted password hashes, expiring HttpOnly sessions, separate guest and account libraries, revision checks for playlists, guest storage recovery, and pagination for feedback and users. Keep those behaviors covered. Verify the browser’s stale-session handling after logout, promotion and revocation. Preserve favourites saved before playback, guest imports, the active playback queue while browsing another mood, and reduced-motion preferences.

Test keyboard navigation, visible focus, screen-reader field names and errors, a 320px-wide phone, desktop layout, and at least one additional browser engine where available. Include failed requests and recovery paths. Record exactly which browsers and deployment modes ran.

## Delivery

Implement the fixes in reviewable commits. Add focused unit, API and browser regression coverage for each changed behavior. Keep the README consistent with commands and features that actually work. Open a pull request and run CI. Include a findings table with severity, affected files, change, test evidence and remaining dependencies. Disclose untested paths and external services that still need configuration. If one item is blocked, continue the independent work and identify the exact outstanding decision.
