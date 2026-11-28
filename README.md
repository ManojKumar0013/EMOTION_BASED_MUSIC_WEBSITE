# NexTune

NexTune is an emotion-based music player built for a User Interface Design project at Amrita School of Computing. Pick one of eight moods or a preset, browse independent music from Jamendo, and build a mix by language and energy level. Start listening as a guest or create an account to carry your library between devices.

## Run the full app

Install Node.js 24 or later and run the following commands.

```sh
git clone https://github.com/ManojKumar0013/EMOTION_BASED_MUSIC_WEBSITE.git
cd EMOTION_BASED_MUSIC_WEBSITE
npm start
```

Open [localhost:8000](http://localhost:8000). The server uses Node's built-in SQLite, HTTP and cryptography modules. There are no npm packages to install. Guests can choose **Log in** or **Sign up** on the home page. The dedicated pages are [login.html](http://localhost:8000/login.html) and [signup.html](http://localhost:8000/signup.html). Signed-in visitors who open either page return to the player. Signed-in libraries are stored in SQLite. Guest favourites, recent activity, mood sessions and playlists stay in the current browser. If guest storage is full, blocked or unreadable, the profile shows a temporary library for the current tab. Earlier stored data stays on the device.

To run just the guest player on a static site, upload **index.html**, **login.html**, **signup.html**, **style.css**, **app.js**, **account.js**, **api.js**, **catalog.js** and **core.js** to the same directory. Serve those files over HTTPS, or HTTP on localhost. The guest player includes discovery, streaming, saved mixes and analytics. Accounts, shared custom tracks and the feedback inbox require the Node server. Keep the SQLite database outside any static web root.

## Listening and playlists

- Choose a mood, browse a preset or search by track or artist. The genre filter and pagination apply to the current feed. Switching feeds leaves the playing queue intact.
- Use the heart next to any track to save it before playing. Favourites retain the track details across reloads. Recently Played records a track when audio starts.
- In **Playlist Builder**, select 5–30 tracks, a lyrics language and an energy level. Availability depends on the catalogue. Preview, reorder by shuffling, remove tracks, rename the mix and save it. Opening a mix in two tabs or on two devices is supported. If one copy changes or is deleted, saving the older draft offers **Save as a copy** and preserves the latest saved version. A library holds ten mixes, 500 favourites, the last 30 distinct tracks played and 2,000 mood selections.
- The analytics chart covers the past seven days. Dashboard mood counts cover retained selections.
- The player supports keyboard controls and a seek slider on mobile. With focus outside an interactive control, use Space to pause or resume, left/right arrows to change tracks and M to mute. Escape dismisses open navigation, or search. Ambient animations respect reduced-motion preferences.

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
