# Puffy Panic 1.14.1

![Updated Mahatma Gandhi plush with three optional looks](gandhi-plush.png)

A new face, round wire frames and a folded shawl for Mahatma Gandhi. The default look has empty hands. The walking stick, pocket watch, lotus and camera shown here are optional. Find them in Closet → Accessories.

# Puffy Panic 1.14.0

![Mahatma Gandhi in his default look, with a walking stick and pocket watch, and with a lotus and camera](plush-wardrobe.png)

Choose a friend in Closet, then use Accessories for a hand prop and a charm. The separate Tools tab controls Bonk. New friends start empty-handed. Returning to a character restores your selection, including previously selected tools. A candy cane uses the hand prop slot. Each regular species also has its own saved look.

The profile saves the outgoing look and the new selection in one database update. Multiplayer shares only the current selection. Publish the matching Realtime Database rules before the client.

# Puffy Panic 1.13.0

![Cricket bats, a broom and a hockey stick on the plush rig](bonk-club.png)

Choose a free tool in Closet → Tools. Tap Bonk or press B near another player. The host checks distance, sight, phase and cooldown. A short slide stops at walls. No damage, points or role abilities are involved. Each swing has an eight-second cooldown, and targets have four seconds of protection. Open tasks stay in place.

Friends shows one Sheru card with a style switch. Existing profiles keep both costume IDs. Publish the matching Database rules with this version to allow the tool slot and bonk event.

# Puffy Panic 1.12.0

![Imran Khan, Nawaz Sharif, Narendra Modi and Sheru Bhai](plush-four.png)

Open Closet → Friends to equip one of fourteen free characters. Sheru Boss and Sheru Bhai are separate looks. The four new models share the gameplay skeleton, with hand props attached to animated joints. The matching Realtime Database rules add four allowed hero IDs.

# Puffy Panic 1.11.0

![Sheru Boss, Chai Chacha, Captain Chiku, DJ Dholu, Lassi Llama and Mirchi Mian](fluff-friends.png)

Open Closet to choose any of ten free characters. The Winter event has ended. Existing balances and purchased accessories are preserved. Snowy Base is now a regular map with fifteen illustrated puzzles. All six maps grant normal XP.

The Firebase rules allow the ten character IDs and retire writes to seasonal balances and purchases. Deploy the matching client and rules together.

# Puffy Panic 1.10.3

The Closet now offers Winter purchases until the end of 31 December 2026 in Pakistan. Doraemon costs 30 points, Spider-Man 50, Hulk 75 and Goku 100. Existing purchases stay unlocked. A separate confirmation shows the remaining balance. Ownership and point deductions are committed together.

The emulator verified exact balances, insufficient funds, incorrect deductions and duplicate requests for all four characters. A simulated mobile client bought Doraemon with exactly 30 points during a double tap. A second session checked all ten unlocks, equipment and persistence.

# Puffy Panic 1.10.2

![Goku, Doraemon, Spider-Man and Hulk in the Winter collection](winter-heroes.png)

The four Winter heroes use their own plush models on the existing animation rig. The same models appear in the shop, lobby, match and voting scenes. The hood pattern is drawn locally once and shared. The preview above is a render of the game models. It is not downloaded during gameplay.

Winter item IDs, prices, ownership and equipped slots are unchanged. The Firebase emulator test purchased and equipped all ten items, rendered the transmitted outfits in a second browser and checked persistence after reload.

# Puffy Panic 1.10.1

Jump now uses a second touch while the joystick is held. A timestamp on an ordinary move drives the remote jump arc. Planar collision and movement limits stay in effect. Remote players remain visible across open doorways with a clear sightline. Locked gates, walls, tall props and blackouts still restrict vision.

A nearby ally no longer takes priority over a valid Imposter target. Revivers can reach an eligible body next to a disconnected player. A disconnected guard cannot intercept an attack.

Verification included a Firebase Database emulator with the release rules and isolated points, ten purchases, a second browser rendering the transmitted looks, page reload and unequip. Three local clients observed a running jump in touch emulation. No production profile grants were made.

# Puffy Panic 1.10.0

Snowy Base adds 15 winter missions. December 2026 ends at 2027-01-01 00:00 in Pakistan. New event matches and purchases close then. Previously unlocked items stay available. Winning Snowy Base awards 5 points per winning Imposter or 2 per winning crew member. The Jester gets no event points.

The six maps now run for 15, 18, 17, 22, 20 and 25 minutes in map order. The host checks for completed objectives and the last elimination before declaring an Imposter timeout. A guarded end update avoids transaction retries caused by unrelated movement. Deploy the matching database.rules.json before the client.

Revivers get rescue markers for eligible bodies. Remote movement uses a monotonic playback clock and discards stale portal updates. The displayed ping remains measured. Network simulations do not measure real mobile hardware or Pakistan routing.

# Puffy Panic 1.9.4

All five layouts double in width and length. The playable footprint grows by a factor of four before furniture and wall thickness are taken into account. Player size, walking speed, interaction distances and the ten-minute match clock are unchanged. The ship rails, hull cutouts, map thumbnails and minimap use the expanded bounds.

Both game engines generate the same rooms, doors, obstacles, portal anchors and mission locations. Firebase continues to store positions in blueprint units. Local play and game logic use world units. The Firebase listener and host action checks convert player and body positions before evaluating distance. The rules are unchanged. Use matching builds for all players and start a fresh room after updating because three openings moved.

Tests cover 131 doors with 17 crossing paths per opening, gated progression, spawn clearances, portal destinations and movement beyond 32 world units. The outer-room test simulates database updates. It does not require production accounts.

# Puffy Panic 1.9.3

Low graphics uses simpler lighting, reduced geometry and per-instance colors for plush details. Fixed parts follow animated joints without rebuilding their local transforms every frame. Devices reporting 4 GB or less use a 720,000 pixel ceiling for the Low 3D drawing buffer and cache up to 32 avatar previews at 96 px. Without a memory hint the smaller budget applies on coarse pointers or up to four CPU threads. HUD resolution and saved graphics settings are preserved.

Frame scheduling keeps the fractional remainder between refreshes. Local tests simulate 60 to 165 Hz and verify the selected cap and recovery after a stall. All 32 build tests passed.

Five scripted Low spawn views in Chromium at 900 × 620 with a 4 GB browser memory hint submitted 239,118 triangles and 476 draw calls combined, compared with 280,970 and 497 in 1.9.2. These measurements describe the scenes and do not predict FPS on physical hardware.

# Puffy Panic 1.9.2

The host reuses each player's role and assigned missions during victory checks. Live progress, eliminations and final results still come from current room data. A host timer follows the current meeting or match deadline. The regular housekeeping check remains as a fallback. Lost connections clear movement input and stale ping readings.

The dashboard adds a join shortcut, illustrated actions and floor plans drawn from the map geometry. Mobile controls adapt to orientation. Leaderboard avatars render as rows approach the viewport. Avatar rendering restores the scene target and keeps shared materials intact.

Local verification passed all 30 build tests, including concurrent victory checks and host timer changes. Three guest browsers on the local server agreed on movement. A separate browser harness with simulated database calls exercised 15 missions on each of five maps. These checks do not measure production Firebase latency or physical mobile performance.

# Puffy Panic 1.9.1

Movement writes can overlap in Firebase mode, with a bounded queue and stale reply protection. Remote players use a short interpolation buffer. The game flushes pending movement before opening a task or taking a portal. The lobby and the match clock show each client's last server acknowledgement time in milliseconds. An expired sample shows a dash.

New clients start with Low graphics. Saved preferences remain in place. Adaptive resolution, simpler meshes and static instancing reduce rendering work. A fixed camera comparison of the five spawn views on Low in local Chromium reduced the sum of submitted triangles from 482,332 to 280,598 and draw calls from 580 to 496. These are scene counts, not a device frame rate benchmark.

The Mansion attic opening is sealed, overhead props clear the spawn camera and returning from a meeting refreshes the door states. Results remove the vote panel and show the 3D airlock or the sealed vault. All maps retain ten minutes of active play, excluding meetings and the role reveal.

The pipe board has aligned ports, progress feedback and a one-tile hint. Both transports check the submitted pipe orientations. Players must use the matching client and server versions.

Run npm run build for 28 regression checks. Local browser checks included three guest clients using the in-memory server, delayed Firebase acknowledgements with a simulated transport, all 75 task completions, and ejection and tie scenes. Production Firebase latency and physical low-end phone performance remain unverified.

# Puffy Panic 1.9.0

Each player gets 15 missions on their map. Space Station retains the original challenges. The other four decks use independent puzzles with Undo and Reset, plus move validation in both transports. The maps include low-poly furnishings and themed mission markers.

Each match starts with the hub and four rooms. Every two completed missions by living crew open two more rooms and their portals. Toy Factory opens fully at six completions and the other maps at eight. Fake tasks do not advance unlocks. The HUD shows the next threshold.

Run npm run build for 24 checks, including 75 challenge solutions and route availability at each threshold. The Firebase client uses the existing progress counter. This release requires no new database paths.

# Puffy Panic 1.8.1

The eight-sector wheel follows the assigned role during the existing ten-second reveal. The meeting tally includes the ejected player, vote counts, voter chips, missed votes and an Imposter verdict. Only the last Imposter's removal grants a role-based crew win. Equal team sizes no longer end a match. The optional Jester, mission wins and timeout rules still apply.

The ejection tunnel, particle bursts, portal trails, role scans and result effects follow quality and reduced-motion settings. Run npm run build for all 23 checks.

# Puffy Panic 1.8.0 review

Start a fresh room with matching client versions. Each player gets all 15 stations once per map. Players share stations with individual credit and different starting points in their lists. Imposters and Jesters receive fake tasks. Existing map routes stay open as in 1.7. The art pass adds vaulted portals, floor inlays, faceted sculptures and wall reliefs without changing walkable routes.

The host rechecks the live roster after a kill, including when the host is a ghost. The result transaction checks round, phase, progress and survivors. Task submissions wait for the minimum time and preserve cargo through unrelated missions.

RTDB rules were published after the Firebase simulator accepted a team total of 150 and a match-end update, and rejected 151. The team counter accepts integers up to 150 and a perfect crew win grants 135 XP. Station IDs through 39 remain valid for older clients. No Firestore migration is required.

Run npm run build for 21 checks including reachable stations, private match finish and reward retries. The Firebase fixtures use simulated operations. They cannot certify production permissions. Run a mixed Google and guest private match and verify the result and rank after reload before promoting.

# Puffy Panic 1.5.0 review

Four rooms open at launch. Every two missions completed by living crew open two more rooms on all five maps. The gates use the existing cumulative progress counter and stay open through votes, deaths and revives. Fake tasks and ghost tasks do not open doors. Every role uses the same adjacent portals. Even one remaining crew member has enough accessible missions to open the whole map.

Rounded walls and themed landmarks block walking, sight and interactions. Gold locks on the map mark closed rooms. Task counters remain personal. The HUD shares unlocked room ranges without naming the players who helped. Nearby witnesses can see an elimination. Other rooms get no elimination cue. This is a visibility feature in the game client. The Firebase transport still distributes shared room state and trusts client movement.

The sound setting controls the musical cues. Reduced motion suppresses particle bursts and portal flashes. A mobile or desktop browser can still require a tap before starting audio.

Run npm run build for regression and progression tests. For a release check, start fresh rooms on matching clients and try the four thresholds, a vote, a revival, a shielded attack, a full task win and a reconnect. Firebase transport tests use simulated database calls. This branch includes the published boolean checks in database.rules.json and adds no new database fields.

# Puffy Panic 1.4.0 review

Each of the five maps has 12 numbered mission rooms around a central hall. Follow the blue pads with P or tap Portal. The hall sends players to Room 1. Numbered rooms connect only to their immediate numerical neighbours, with no wraparound. Walk back through the doors to reach the hall. Each trip starts a four-second cooldown. Landing positions depend on roster order and work the same way for every role.

During play, room boundaries and sight lines limit visibility of players, labels and bodies. Report and revive require proximity and a visible body. Anyone alive can call a vote after cooldown. People in the same room may witness a kill. Firebase clients still receive shared match state, so these visual limits do not hide information from modified clients.

Run npm run build for mission reachability, portal routing, cooldowns, landing positions, sight lines and match rules. Use matching client versions for all players. The Firebase staging checks below remain required before promotion.

# Puffy Panic 1.3.1 review

Publish the compatible Realtime Database rules before promoting this client. Compare database.rules.json with the live rules first. The earlier six-task and 40-total limits can reject mission progress, results, or five-player starts. This version accepts up to 12 missions per crew member, 48 team missions and 120 XP. It keeps existing history and profile keys.

The 1.3.0 host logged all event failures against the event key even when the failing operation touched another path. It claimed an event before applying it and deleted the event even on failure. The new handler queues actions, applies each action and its event deletion together, and clears individual vote and chat entries. This works with child-level cleanup grants. Rejected writes are logged with the action and stage. No public write grant was added.

Local tests cover map reachability, voting, both win engines, action write structure, simulated denial, and three-client voting and final-kill outcomes. The exact deployed denial requires live rule inspection. Run staging checks against the deployed rules and candidate rules before release. In particular, verify Google and anonymous hosts, shield, revive, voting, chat cleanup, a five-player start and a 12-task win. The tests do not run a Firebase emulator or exercise production accounts.

# Puffy Panic 1.3 review

The static Vercel build runs index.html in Firebase-direct mode. The Node authority and its in-memory adapter remain available for development. The older START-HERE.md instructions for server-managed gameplay and Firestore statistics describe a different deployment mode. Do not use that access table to infer the permissions of the static game.

## Release and rollback

Keep this branch separate until approved. No live database or deployment change is part of this commit. Use an isolated Firebase test project or the Realtime Database emulator before release. Compare the deployed rules with database.rules.json and preserve unrelated paths. Test both providers and older profiles before coordinating the rules and client rollout. New clients need the ppRanks rules and meeting cleanup grants. Existing tabs may still run older code, so allow active matches to finish. Roll back the hosting build and the corresponding prior rules together if needed. Never restore a stale snapshot over active player data.

The existing no-store version.json is the shared policy. Keep currentVersion, latestVersion, package.json, APP_VERSION and SW_VERSION aligned with the artifact. Set minSupportedVersion to the oldest permitted build. Setting mandatory to true requires latestVersion even for clients above the minimum. Older clients may only honor minSupportedVersion. Use a new version for each release. The static hosting headers and service worker bypass cached navigation, configuration and game APIs. A stale bundle must load a newer build to unlock. An unavailable or invalid policy on startup blocks entry with a retry button. Once verified, a transient outage during a session does not end the current round.

The gate covers normal UI, history navigation inside the game, restored tabs and update retries. A previous build cannot acquire new enforcement code without loading it. A modified client can ignore the gate and directly call Firebase. Auth identifies the account, not the bundle. This release has no trusted client attestation or authoritative match server in the static deployment.

## Rankings and trust

- The authenticated RTDB board mirrors seven counters from ppProfiles plus the chosen display name and species/color avatar. Firebase UID is the record key. Email, provider, purchase data, history and tokens are excluded. Players should choose a public nickname. Only named profiles with a finished match qualify. Existing qualified accounts enter on next successful sync. No bulk backfill or reset occurs.
- The first query reads at most 100 indexed entries. The UI renders 20 at a time. Ties follow descending Firebase key order. Finding your rank below 100 requires additional 100-row cursor reads until your entry is found. This costs bandwidth for lower-ranked accounts and concurrent changes can shift pages. Refresh to repeat the query.
- History is keyed by room ID because this game ends a room after one match. The profile update writes history and exact counter deltas together. A retry reads the recorded award. A failed rank projection can be retried on login or by opening Ranks. Legacy Firestore records remain untouched. The board uses direct RTDB counters only.
- The rules restrict direct counter changes, require matching match evidence and reject editing existing history. They do not independently validate host-controlled role assignments, task evidence or match outcomes. A malicious host or cooperating clients can manufacture play. Existing statistics have no retroactive provenance check. Treat these as social rankings.
- The client checks the 3–5 roster and deals one Imposter. This is not an adversarial admission lock. Stress simultaneous joins, host migration and multiple tabs for one UID before release. Guest continuity depends on the original anonymous Firebase identity remaining available. No account linking was added.

## Validation

Run npm run build on Node 22 or later. It checks both scripts and the inline game module and runs the tests in tests/review.cjs. The Firebase-direct tests use controlled data and capture writes. They do not compile or execute Firebase rules.

Local Chromium testing used the matching Three.js 0.180.0 files, software WebGL and the existing local adapter for multiplayer. Exercises included local guest and simulated Google paths, naming, Quick Play, settings, graphics, stats, private room creation and joining, ready/start, three clients, one Imposter, mobile and keyboard HUD separation, resizing, meeting chat, voting out the Imposter and consistent Crew results with 20 XP for the Imposter and 60 XP for each Crew player. Sizes included 360×780, 844×390, 760×960, 1366×768 and 1920×1080. A separate browser fixture exercised seven categories with 127 records, personal rank 118 and incremental display through row 100. A localhost worker test exercised a stale bundle, Escape, outside taps, history and local storage changes, a stale refresh, an updated bundle and offline navigation.

Before merging, run real Google and anonymous authentication, rules compilation, allowed and denied reads/writes, replay attempts, reconnects, storage limits and concurrent 4–5 player matches against staging. Verify deployed host headers and installed Android/Windows PWA behavior. Measure frame timing and battery use on physical devices. Browser simulation does not establish those results or exhaustive coverage of every screen, task and role.
