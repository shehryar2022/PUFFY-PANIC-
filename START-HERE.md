# Puffy Panic
### Cute Looks. Dangerous Secrets.

**Windows par shuru karein.** ZIP extract karein. Firebase mein Google aur Anonymous sign-in enable karein. Neeche diye gaye PowerShell commands mein apna exact database URL aur server credentials ka path lagayen. Browser mein localhost khol kar 3–5 players ke saath match shuru karein. Private key kabhi HTML mein, shared ZIP mein ya public folder mein na rakhein.

## What runs where

The game starts from a single HTML file. It loads Three.js 0.180.0 and the Firebase web SDK 11.10.0 from CDNs. Fonts, characters, controls, scenes, sounds and game screens are embedded. Internet and WebGL 2 are required.

Run the included Node authority beside the HTML. It serves the game, the install manifest, icons and the embedded service worker from the same origin. It also verifies Firebase ID tokens and runs the match. Opening the HTML from disk or uploading it alone to a static host cannot run multiplayer.

The target is the existing **puffy-panic** project. Nothing in this delivery has been deployed. No billing change, Cloud Functions, new project, data import, data reset or Storage upload is needed.

## Firebase setup

1. In the [Firebase console](https://console.firebase.google.com/project/puffy-panic/overview), confirm the project ID. Open Authentication, then Sign-in method. Enable Google, select a support email and enable Anonymous. Leave automatic anonymous account cleanup off to retain guests. Under Settings and Authorized domains, add the host used to play, including localhost for local Google tests. Allow Google popups.
2. Check that the default Cloud Firestore database exists. Under Realtime Database, open Data and copy the exact HTTPS instance URL, including its region if shown. Remove the final slash. This value was missing from the supplied web configuration. The server passes only that public URL to the browser via /runtime. Do not substitute the project console URL or a Storage bucket.
3. **Review existing rules before publishing.** No deployed rules were available for comparison. Export or copy both current rulesets first. The supplied files deny all unspecified client paths. If other apps use this project, merge their legitimate access separately and check for broad parent grants that would expose game data. Publishing a whole ruleset can interrupt another app's access. Test the combined configuration before rollout.
4. In Firestore → Rules use the text from `firestore.rules`. In Realtime Database → Rules use `database.rules.json`. Publish the reviewed rules in each matching service. No extra composite indexes are required for the game's queries. No Storage access is requested.
5. Use an identity on the trusted server with access to read Firebase Auth users for token revocation checks, to read and write the default Firestore database, and to administer the selected Realtime Database. Prefer an attached service identity and Application Default Credentials. If using a local service account file, keep it on the trusted host outside the game directory. Grant only necessary access. Keep Admin credentials off players' devices. Nobody joining the game needs that file.

## Start on Windows

Install Node.js 22 or 24 and npm. In PowerShell, open the extracted folder containing the HTML and server, then run the following after replacing both placeholders. Use the real URL from step 2. Omit the credential variable if the host already provides suitable Application Default Credentials.

```powershell
npm.cmd install --no-save firebase-admin@13.10.0
$env:DATABASE_URL = "PASTE_EXACT_HTTPS_DATABASE_URL_HERE"
$env:GOOGLE_APPLICATION_CREDENTIALS = "C:\Private\puffy-admin.json"
node server.cjs
```

Keep the process running. Visit [http://localhost:3000](http://localhost:3000). The startup message only confirms that the HTTP server is listening. Signing in and creating a private room also test the credentials and databases. With production credentials this creates real records. Test with designated accounts.

## Serve Android and remote players

Use a trusted, always-on machine you control. Run **one** Node process for all rooms. The process listens on 127.0.0.1 and port 3000 by default. Set PORT or HOST in its environment as needed. For example, on Linux with credentials already supplied by the host, run the following from the extracted directory.

```sh
npm install --no-save firebase-admin@13.10.0
export DATABASE_URL='PASTE_EXACT_HTTPS_DATABASE_URL_HERE'
node server.cjs
```

Point an HTTPS reverse proxy at this server. Forward every path including /api and /runtime, retain Authorization headers and disable shared response caching. Never serve the extracted directory as a public file tree. Configure request throttling for sign-in and write endpoints at the proxy. Avoid logging authorization headers. Add the public domain to Firebase Authentication. Use that same HTTPS address on all devices. A localhost invite works only on the same machine.

Chrome or Edge may offer installation from the browser menu or Settings in the game. Installation depends on browser support. The worker displays a reconnect message offline. Gameplay needs the network. Check mobile Google sign-in in a normal browser tab if an installed window blocks popups.

## Play a match

- Each player signs in with Google or a separate guest identity. Use distinct browser profiles or devices. A guest persists in that browser until sign-out, site data loss or account removal. There is no recovery by Google and no account-link button.
- Create a private room, choose one of five maps and share the code or invite. Quick play joins a public lobby or opens one. No bots fill empty seats. All players, including the host, must mark Ready. The host starts with 3–5 players. Changing the map or Jester option resets readiness.
- Move with WASD or the touch stick. Drag outside the controls to orbit and tilt. Scroll or press + and − to zoom. Press C or tap the focus icon to recenter. Change sensitivity, sound and graphics in Settings.
- Follow the mint dots. Walk close to the station, then select Mission. Repeat a signal, set five sliders or cycle colored ports to match their numbers. Ghosts still finish crew missions. The central pink bell allows one emergency meeting per player. Report a body before the next meeting. Living players can send short messages and vote for 45 seconds. A tie or winning skip ejects nobody.
- The Doctor shields another player for 16 seconds. The Reviver has one rescue before the body is reported. The Imposter can eliminate in range and turn out the lights. Fake completions never count. A five-player host can replace the second Citizen with a Jester, who wins only by being voted out.
- Crew win at full completion or when the Imposter is removed. The Imposter wins at two survivors or when the 15-minute clock expires. A finished match is worth 20 XP plus 5 per crew task and 40 for winning. Leaving forfeits rewards. Every 100 XP adds a level. The final cosmetic tiers unlock at levels 2 and 3. Stats shows the latest ten matches.

## Access and data audit

| Location | Access and operations |
| --- | --- |
| Firestore ppPlayers/{uid} | The owner can get and listen with the matching sign-in provider. A server transaction creates the UID, account type, provider, display name, timestamps, level, XP, totals, achievements, cosmetics and equipped items. A returning login updates the timestamp. The server validates equipped choices against unlocked IDs. |
| Firestore ppPlayers/{uid}/history/{roomId} | Matching owner only. The client orders by at descending and requests ten entries. Rules cap queries at twenty. The server creates one record per participant and updates profile totals in the same transaction. Room ID is the idempotency key. |
| Firestore ppRooms/{roomId} | Server-only metadata. Code, phase, map, public flag, count and update time. Closed records remain. No client room query or deletion. |
| RTDB ppLive/{roomId}/access/{uid} | Server-only provider and membership gate. A random room ID is independent of the invite code. |
| RTDB ppLive/{roomId}/live | Members with matching provider may read. Only the server writes roster, appearance, motion, readiness, meeting, chat, voted flags, timer, progress, bodies and outcomes. Movement uses batched deltas, with client interpolation. Actual role assignments are disclosed here only at results. |
| RTDB ppLive/{roomId}/online/{uid} | Members read presence. Only the member can set their own flag to true or remove it. The client uses .info/connected and onDisconnect. Presence alone never authorizes a game action. |
| Server memory | Room allocation, host transfer, secret roles, individual completions, vote targets, shields, cooldowns and challenges. Requests use Firebase ID tokens. The server returns private state only for the caller. Movement is checked for distance and collision. |

No client writes to Firestore. The only direct client database writes are the user's RTDB presence flag. The Admin SDK operates outside client rules, so the authority validates role permissions, phase, timing, proximity, inventory, votes and task claims. Cleanup removes only the temporary room subtree. The API includes no player deletion or account conversion operation.

## Operations and limits

- Live matches are in memory. A restart interrupts active rooms. Do not load-balance independent processes. Wait for the saved result before stopping. A crash during a pending reward write may lose the unsaved result. Completed Firestore writes persist.
- Heartbeats run every 5.5 seconds. Missing players are marked offline after about 15 seconds. Host transfer follows. After about 55 seconds the player forfeits. Reopen with the same identity before that deadline. Lobbies expire after 30 minutes and result rooms after 150 seconds.
- A Google or guest profile is bound to its first provider. The game never links or migrates accounts. Firebase database rules cannot disable Firebase Authentication's own credential-link APIs for a modified external client. A mismatched provider cannot use that profile. An ID token is checked for revocation at login and validated on subsequent requests. An already issued token can remain valid until expiry.
- Players can inspect shared positions and automate puzzles in a modified browser. Darkness is visual. The server checks claims and movement but cannot prove human input. Free text is escaped, rate limited and restricted to living meeting participants. There is no automated content moderation. Before a large public launch, plan moderation, abuse monitoring and capacity testing. Watch Firebase usage and bandwidth on Spark.
- No live project access, real Google consent, physical Android or Windows device testing, sustained load testing or public deployment was performed. The test environment used a separate local emulator namespace only.

## Official references

[Admin credentials](https://firebase.google.com/docs/admin/setup) · [Verify ID tokens](https://firebase.google.com/docs/auth/admin/verify-id-tokens) · [Google sign-in](https://firebase.google.com/docs/auth/web/google-signin) · [Anonymous sign-in](https://firebase.google.com/docs/auth/web/anonymous-auth) · [Database URL](https://firebase.google.com/docs/database/web/start) · [Presence](https://firebase.google.com/docs/database/web/offline-capabilities)

## Test record · 19 December 2026

Tested locally with Node 24, Firebase Admin 13.10.0, Firebase CLI 14.27.0, Auth, Firestore and Realtime Database emulators, and headless Chromium with software WebGL. The harness redirected the Firebase project ID and service endpoints to local emulators. The release uses the supplied Firebase configuration unchanged. Browser tests used locally retrieved copies of the pinned web dependencies.

| Check | Observed result |
| --- | --- |
| Firestore and RTDB rules | Both loaded. 168 expected allow or deny outcomes passed across seven identity cases. This includes anonymous and Google owners, cross-player reads, provider mismatch, unsupported providers, unauthenticated access, missing membership, protected writes, malformed presence and direct votes or task changes. |
| Browser account flow | An emulated Google credential created a Google profile. Signing out and using Play as Guest created a separate anonymous UID. The history view loaded for the new account. The external Google popup script was blocked by the isolated browser test harness, so real OAuth consent remains unverified. |
| Browser game flow | Verified desktop and portrait layouts, guest login, changing species, saving a look, private lobby, role card, three-player HUD, keyboard movement and refreshing back into the running match. All five maps rendered in Chromium. |
| Five players | Verified private room capacity, sixth-player rejection, unauthorized start rejection, duplicate join handling, standard role counts, no roles in the live snapshot before results, invalid movement and task rejection, sabotage, elimination, report, chat, ghost restrictions, duplicate vote rejection, ejection, victory and Firestore save acknowledgement. Public matchmaking and host departure also passed. |
| Four players and variant | Verified a Reviver rescue, denial of a second rescue and a Doctor shield blocking elimination. An optional five-player Jester won by ejection. |
| Three players | Walked authenticated emulator players to Space Station terminals. Rejected wrong and repeated claims, excluded the fake task, counted ten crew completions and observed immediate victory at 10/10. |
| Navigation geometry | All 26 terminals were reachable in a half-unit grid traversal. A collision sampling script exercised 38,664 camera directions at 3,222 reachable grid positions across all five maps, including near-wall positions. This is a geometry check, not a manual playthrough of each corridor. |

The multiplayer tests used separate authenticated emulator clients. No automated opponents or test identities ship in the game. The checks do not certify that every UI control, puzzle variation, browser, network condition or device is bug free.
