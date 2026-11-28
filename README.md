# NexTune

Pick a mood and turn it into a listening session. NexTune is a User Interface Design project from Amrita School of Computing that combines independent music discovery, a player and a playlist builder.

![NexTune’s home screen with the mood picker and player navigation](docs/images/overview.webp)

[Open the guest player](https://manojkumar0013.github.io/EMOTION_BASED_MUSIC_WEBSITE/)

## From mood to mix

1. Choose one of eight moods, browse a preset or search for a track or artist. Browse another feed while your playing queue continues.
2. Use the **heart** to save a favourite. Recently Played records a track when audio begins.
3. Open **Playlist Builder**, choose 5–30 tracks, a lyrics language and energy level. Shuffle, remove tracks, rename the mix and save it.

| Edition | Where your library lives | Available features |
| --- | --- | --- |
| Static guest player | Current browser | Discovery, streaming, mixes and listening analytics |
| Full Node app | Signed-in libraries in SQLite | Cross-device libraries, accounts, custom tracks and feedback inbox |

## Run the full app

Install **Node.js 24 or later**. From the repository root:

```sh
npm start
```

Open `http://localhost:8000`. The server uses Node’s built-in HTTP, cryptography and SQLite modules. Streaming and catalogue searches use Jamendo and need internet access.

## Controls and library limits

Use **Space** for play/pause, **M** for mute, and the **arrow keys** to skip tracks when focus is outside an input or button. The mobile player has a seek slider. A library holds ten mixes, 500 favourites and the last 30 distinct tracks played. If two tabs edit a mix, the older draft can be saved as a copy.

## Hosting and administration

| Setting | Default | Purpose |
| --- | --- | --- |
| `PORT` | `8000` | HTTP listener |
| `HOST` | `127.0.0.1` | Bind address |
| `NEXTUNE_DB` | `data/nextune.sqlite` | SQLite database on a persistent, writable volume |
| `JAMENDO_CLIENT_ID` | Existing public demo ID | Jamendo app identifier sent to browsers |
| `NODE_ENV` | Development | Set to `production` behind HTTPS for Secure session cookies |

For a public instance, put the Node server behind an HTTPS reverse proxy that preserves the public Host header. Back up the database using SQLite's online backup facility or take a filesystem snapshot with the service stopped. Keep the database and its WAL files together. Configure your own public Jamendo client ID and review Jamendo's terms for your intended use. On static hosting the demo ID is in `catalog.js`.

**Administrator setup.** Register an ordinary account, verify who controls it, then run this command on the server with the same `NEXTUNE_DB` setting. After a role change, sign in again to open **Admin Panel**.

```sh
node server.js grant-admin operator@example.org
```

Admins can manage HTTPS custom audio and artwork, view registered users and read submitted feedback in the Site tab. Contact submissions are delivered to this inbox. The app sends no email. Account registration uses email as a login name. Email verification, password recovery and Google OAuth are outside this release.

Use `node server.js revoke-admin operator@example.org` to remove the role. A role change invalidates every session for that account in the same database transaction. Repeating a command for the existing role leaves active sessions intact. The admin Users tab and feedback inbox load 50 records at a time, newest first.

Sessions expire after seven days. Returning tabs check their account identity. If startup cannot reach the account service, the player offers a retry or an explicit choice to use the local guest library. Static hosts that return a missing API endpoint open directly in guest mode. Passwords use salted scrypt. Rate limits are applied to the direct network peer. If the app sits behind a proxy, configure per-client limits at the edge and account for the shared upstream limit of 30 authentication attempts per ten minutes.

## Upgrading an existing browser

The original release stored demo identities, roles and listening records on the device. Create a new account for the server edition. Old password hashes and admin flags are never submitted to the server.

If this browser has legacy listening data on the same origin, open **Dashboard → Import earlier listening history** while using the guest player. Import is optional because the previous library was shared by everyone using that browser. It keeps existing guest records first when collections reach their limits and copies available favourites, recent tracks, saved mixes and mood history into the guest library. For ID-only favourites, it looks up available Jamendo tracks. Earlier storage stays in place. Site operators can review and re-add custom tracks through the admin panel.

## Changes from the original release

| Finding in the original implementation | Upgrade |
| --- | --- |
| A signup email determined admin status. Browser storage held passwords and roles. | Server-side account checks, salted password hashing, expiring HttpOnly cookies and operator-granted admin access. |
| All accounts shared listening history and playlists under the same local keys. | Account libraries are tied to database user IDs. Guest data has a separate store. |
| Song IDs, artwork links and other dynamic values were interpolated into HTML or event handlers. | Track and user values are rendered through DOM text and attribute APIs. Media URLs are validated and scripts are restricted to the same origin. |
| The builder wrote to a different queue, and language and energy selections did not affect requests. | All playback entry points use the same queue API. Builder settings map to Jamendo language and speed filters. |
| Favourite IDs could outlive their metadata. Network responses could overwrite a newer mood, and pagination could count custom songs. | Full track records persist. Requests have cancellation, timeouts and retry states. Offsets count raw catalogue results. |
| Playing a track, loading metadata and actually hearing it were counted inconsistently. | History updates on the media playing event. Unavailable Jamendo streams get one catalogue refresh. |
| Feedback showed “sent” after writing to local storage, and the builder loaded an unpinned Vue script from a CDN. | Feedback is acknowledged after a server write. The builder runs locally as a JavaScript module. |
| Mood cards and progress controls depended on pointer input. | Native buttons, form labels, keyboard seeking and reduced-motion support cover the primary flows. |

## Verification

Run the library and API regression suite with `npm test`. The browser smoke suite uses a temporary SQLite database, deterministic catalogue responses and a playable WAV fixture. It covers guest and account flows at mobile and desktop sizes.

```sh
python -m pip install playwright
python -m playwright install chromium
python tests/browser_smoke.py
```

Set `CHROMIUM` to use a specific Chromium executable. GitHub Actions runs both suites on pushes and pull requests.

## Project files

| Path | Responsibility |
| --- | --- |
| `index.html`, `style.css` | Accessible page structure, responsive layout and mood effects |
| `app.js` | Navigation, playback, discovery, builder and administration |
| `login.html`, `signup.html`, `account.js`, `api.js` | Account pages, session checks and shared API requests |
| `catalog.js` | Jamendo requests, response checks and pagination counts |
| `core.js` | Shared track validation, playlist restoration and library operations |
| `server.js` | Accounts, sessions, SQLite persistence, feedback inbox and admin APIs |
| `tests/` | Library, server and browser regression coverage |

The original team is credited on the About page. Music and artwork are supplied by their respective artists through [Jamendo](https://www.jamendo.com/). See the [Jamendo tracks API](https://developer.jamendo.com/v3.0/tracks) for catalogue parameters.
