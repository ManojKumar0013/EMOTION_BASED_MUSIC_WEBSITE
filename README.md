# NexTune

NexTune is an emotion-based music player built for a User Interface Design project at Amrita School of Computing. Pick one of eight moods or a preset, browse independent music from Jamendo, and build a mix by language and energy level. Start listening as a guest or create an account to carry your library between devices.

![NexTune Home with mood selection and the Afterglow music player](docs/player-preview.webp)

## Run the full app

Install Node.js 24 and run the following commands.

```sh
git clone https://github.com/ManojKumar0013/EMOTION_BASED_MUSIC_WEBSITE.git
cd EMOTION_BASED_MUSIC_WEBSITE
npm start
```

Open [localhost:8000](http://localhost:8000). The local edition uses Node's built-in SQLite, HTTP and cryptography modules. PostgreSQL deployments use the pg driver installed by npm ci. Guests can open the profile menu and choose **Log in** or **Sign up**. The dedicated pages are [login.html](http://localhost:8000/login.html) and [signup.html](http://localhost:8000/signup.html). Signed-in visitors who open either page return to the player. Signed-in libraries use the same database as the account. Guest favourites, recent activity, mood sessions and playlists stay in the current browser. If guest storage is full, blocked or unreadable, the profile shows a temporary library for the current tab. Earlier stored data stays on the device.

For a static guest site, run `npm run build` and publish the contents of `dist/`, including the media directory. The guest player includes discovery, eight original mood instrumentals, streaming, saved mixes and analytics. Accounts, shared custom tracks and the feedback inbox require the server edition.

## Deploy accounts on Vercel with Neon

1. Create a Neon PostgreSQL database for NexTune. Use a role allowed to create the NexTune tables and indexes. The Vercel build applies [deploy/neon.sql](deploy/neon.sql) in a transaction. Existing rows are preserved on redeploy. Existing SQLite installations continue using their own database. A new Neon database starts with empty accounts and libraries.
2. Import this repository into Vercel, choose the repository root and the **Other** framework preset, and use Node.js 24. Set the server-side environment variable `DATABASE_URL` to the **pooled** connection string from Neon's Connect dialog, including its TLS settings. Use a separate Neon branch or database for preview deployments.
3. Deploy. The repository config runs `npm run build:vercel`, checks the database connection, builds public assets into `dist` and sends same-origin `/api/*` requests to one Node function. Open `/signup.html`, create an account, save a favourite, sign out, then return through `/login.html`. Secure session cookies work over the deployment's HTTPS origin.

Vercel hosts both the player and its API in this setup. Render is an alternative for running the long-lived Node server: set `HOST=0.0.0.0`, `NODE_ENV=production` and the same server-side `DATABASE_URL`, install with `npm ci` and start with `npm start`. Use the Render service as the origin for both pages and API.

To run PostgreSQL locally, export the connection string in your shell and run:

```sh
npm ci
npm run db:init
npm start
```

Signup and login work without email delivery. To enable verification and password recovery on Vercel, configure [account email](#account-email) and redeploy. The login page shows the recovery link when delivery is configured. For Neon backups use the provider's restore facilities or PostgreSQL backup tools. Keep the connection string in your deployment environment settings.

## Listening and playlists

Selecting an emotion fills the main song list immediately with three NexTune Studio instrumentals. Each emotion opens with its own recording. Angry starts with *Redline*, Sad with *Rain on Glass* and Calm with *Night Tide*. These recordings ship with the site and play even when Jamendo is unavailable.

- Press **Play all** to start the visible mix or **Shuffle** for a different playback order. Enable **Play on mood selection** to start each new mood or preset with one tap. The browser remembers this preference. With it off, selecting a mood leaves the current song playing.
- Jamendo adds full-length songs below the Studio selections. Discovery tries exact tags, then related tags, then a similar tempo for moods with an energy mapping. The feed identifies broader matches. A selected genre or playlist language stays in force. Use **Load more** to continue the same result set, **Clear genre filter** to expand a selection, or **Retry** after a catalogue error.
- Open **Playback queue** in the Now playing card to see what's lined up, jump to a track, or repeat one track or the whole queue. Starting playback captures the tracks currently shown. Later results and mood changes leave that queue in place until you start another one.
- Search by title or artist. Matching Studio recordings appear immediately and stay playable during catalogue outages.
- Use the heart next to any track to save it before playing. Favourites retain the track details across reloads. Recently Played records a track when audio starts.
- In **Playlist Builder**, select 5–30 tracks, a lyrics language and an energy level. An empty search keeps your current draft, edits and save options. Availability depends on the catalogue. Preview, reorder by shuffling, remove tracks, rename the mix and save it. Opening a mix in two tabs or on two devices is supported. If one copy changes or is deleted, saving the older draft offers **Save as a copy** and preserves the latest saved version. A library holds ten mixes, 500 favourites, the last 30 distinct tracks played and 2,000 mood selections.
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

Admins can manage HTTPS custom audio and artwork, view registered users and read submitted feedback in the Site tab. Contact submissions are delivered to this inbox. The server can send verification and password-reset links through a configured local mail transport. Signed-in listeners can open **Account settings** from their profile.

Use `node server.js revoke-admin operator@example.org` to remove the role. A role change invalidates every session for that account in the same database transaction. Repeating a command for the existing role leaves active sessions intact. The admin Users tab and feedback inbox load 50 records at a time, newest first.

Sessions expire after seven days. Returning tabs check their account identity and library version. Opening Favourites also checks for changes from other devices. Hearts reflect taps immediately and revert if the save fails. If startup cannot reach the account service, the player offers a retry or an explicit choice to use the local guest library. Static hosts that return a missing API endpoint open directly in guest mode. Passwords use salted scrypt. The database persists ten-minute authentication limits across restarts. Each client address has 300 authentication attempts per window, and each normalized email/address pair has 24. Throttled requests include a Retry-After header. The direct peer identifies the client unless its exact address is in NEXTUNE_TRUSTED_PROXIES.

### HTTPS and mail delivery

The server edition serves the origin root. Bind Node to loopback and include [the nginx location](deploy/nginx-location.conf) inside your HTTPS virtual host. Set `NODE_ENV=production`, `NEXTUNE_TRUSTED_PROXIES=127.0.0.1` and `NEXTUNE_DB` to a file in a private persistent directory owned by the service account. The proxy overwrites X-Real-IP and preserves the public Host, including a non-default port. Put an additional trusted hop in the allowlist only after configuring it to overwrite the header. GitHub Pages runs the static guest edition under the repository subdirectory.

### Account email

On Vercel, set these three server-side variables for Production and redeploy. Use a separate sending configuration and a matching origin for any preview that sends mail.

| Variable | Value |
| --- | --- |
| `RESEND_API_KEY` | A Resend sending key for your verified sender domain |
| `NEXTUNE_MAIL_FROM` | A plain sender address on that domain, such as `accounts@your-domain.com` |
| `NEXTUNE_PUBLIC_ORIGIN` | The exact public HTTPS origin that serves the player and API, without a trailing slash |

Verify your sender domain and disable open and click tracking for account emails so the original verification and reset links reach the inbox. See [Resend domain setup](https://resend.com/docs/dashboard/domains/introduction). On a long-lived Node host, you can use an absolute `NEXTUNE_SENDMAIL` executable path in place of `RESEND_API_KEY`. The program must accept `-i -t` and read mail on stdin.

To check delivery, sign up with a mailbox you control. In Account settings, choose **Send verification link**, open the message in the same signed-in browser, and confirm the address. Sign out, choose **Forgot your password?**, request the reset email, and set a new password. Sign in with it and confirm your saved library returns. Existing users can verify through Account settings. A verified address is required for recovery.

Recovery responses are generic. The Vercel function keeps the provider handoff running after the response. A failed handoff invalidates its token and logs a redacted diagnostic. Requesting a fresh link replaces an earlier link of the same type. Links expire after 20 minutes, and a successful reset ends every session for that listener.

The migration adds email verification and version fields in place. Existing accounts keep their IDs, password hashes, library and roles. They can still sign in and listen while unverified. Owners can verify their address in Account settings to enable password recovery. Handle legacy accounts whose owners have lost both their password and verified access through your support process.

### Data, retries and backups

Account export contains the signed-in profile and listening library. Erasing history clears recent tracks, play counts and mood selections. Favourites and playlists are independent. Account deletion requires the current password and the word DELETE. It removes the account, library, sessions, tokens and retry receipts in one transaction. Feedback keeps its submitted name, email, text and timestamp in the separate operator inbox. Anyone can submit feedback with an email address, so the app cannot assign authorship based on that address alone. Guest libraries and older browser imports stay on their originating device. Clear site data locally to erase them.

The player sends a unique request identifier with each account change and retries once after a lost response. The database remembers the identifier for 24 hours. Reusing an identifier for different content returns a conflict. After expiry a new request can apply again. With a current library version, success returns a compact acknowledgement. A stale client or replay receives the latest library. The first signed-in visit still reads the bounded account library. The admin catalogue and per-mood custom feeds load up to 50 tracks per page. Concurrent song edits and deletions check the revision shown by the editor.

Use Node 24's online SQLite backup API with a fresh destination path in a protected directory.

```sh
NEXTUNE_DB=/srv/nextune/data/nextune.sqlite node backup.js /srv/backups/nextune-2026-11-28.sqlite
```

The command creates a mode-0600 snapshot, checks SQLite integrity and refuses to overwrite a file. Store backups encrypted with restricted access. The operator sets the retention period and the process for honoring account erasures after recovery. Previously taken snapshots retain earlier records until expiry. Restore to an empty private directory with the service stopped. Set NEXTUNE_DB to the restored file, remove expired credentials and invalidate all restored sessions and mail links before reopening public access. Reapply deletions and erasures made after the snapshot. Run a disposable restore rehearsal before relying on backups.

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

The [upgrade review](UPGRADE-REVIEW.md) records the base commit, findings, fixtures and measured payload sizes.

Run the library and API regression suite with `npm test`. The browser smoke suite uses a temporary SQLite database, deterministic catalogue responses and a playable WAV fixture. It covers guest and account flows at mobile and desktop sizes.

```sh
python -m pip install playwright==1.55.0
python -m playwright install chromium firefox
python tests/browser_smoke.py
BROWSER_ENGINE=firefox python tests/browser_smoke.py
```

Set `CHROMIUM` to use a specific Chromium executable. GitHub Actions also exercises the HTTPS proxy on Ubuntu. A separate PR job samples the public Jamendo catalogue and a stream URL. Provider availability is reported independently of the fixture suites.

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
