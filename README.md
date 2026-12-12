# Love Lie Detector

A camera game for one or two players with ten seconds per question. It follows one face at a time, zooms in on eyes and lips and charts facial movement. No account or API key is required.

## Play

1. Pick a prompt with shuffle or type a question using the pencil. Ask permission before including another person.
2. Wait for the tracker to show **Ready**, select **Start camera** and allow camera access. For optional sound levels and pitch, tap **Mic off** before the round. **Try demo** uses a generated portrait and simulated readings without device permissions.
3. Once the tracker sees a face, select **Start test**. Relax for the first second, then answer. The timer pauses when the face disappears. After 15 seconds without a face, the app cancels the round.
4. In solo play, the camera and optional microphone stop after the result. Use **History** to review or clear up to 20 summaries held in memory. Reloading the page clears this history.

## Two players

1. Select **Two players**. Add aliases and enter 1–8 questions. Check the wording first. Both players get the same locked list in the same order.
2. Choose **Play on one device** or **Create invitation**. For remote play, **bookmark the private report link** including everything after `#`. The app keeps a shortcut in this tab’s `sessionStorage`. Ask the guest’s permission and send only the invitation link to someone you trust.
3. Start the camera once per turn. The questions run automatically with a **three-second countdown** between them. The camera and optional mic stay on through the last question, then stop before review or handover to the next player.
4. During review, add optional typed answers and decide whether to share the results. On one device, pass it to the second player and compare results locally. For invitations, each role can submit once. The invitation never displays the host’s answers.
5. Open the private report link to see submissions. Compare answers and game labels by question. **Show readings** reveals peak smile, eye openness and brow lift, the biggest expression change and median pitch if measured. **Print or save PDF** includes all readings.

Anyone with the invitation can take the guest turn. Anyone with the report link can see shared results and close the challenge. Both links expire after **seven days** or when the host closes the challenge. Saved PDFs remain available after expiry.

### Optional live video

Agree before going live. Send the invitation first, then select **Go live** on the host dashboard and allow camera access. Keep this tab visible. If you switch apps, sharing stops and you can tap **Go live** again. On the guest’s welcome screen, choose **Join live** to see the host or **Take the test** to play independently. Anyone with the invitation could join while the host is sharing.

WebRTC sends only the host’s video to the guest, with audio off. The guest sends no video or audio. Face tracking always uses the test taker’s own camera on their device. The guest’s test can start while video connects. A late connection joins the current question without resetting the clock. The host can select **Take my test** while live. This reuses the same camera, and the guest continues to see the host until sharing stops or the host finishes. **Stop live** ends sharing without interrupting either test. Incoming video is never used for scoring.

The browsers use Cloudflare STUN to find a direct connection, which can reveal network addresses to the other player. If that path stalls, the app can relay low-resolution, encrypted video frames over a WebSocket. The relay accepts only the host’s frames and never saves them. Each side gets a single-use ticket valid for up to 90 seconds, separate from the invitation and report links. The relay can run up to 30 minutes. Either player can stop live video. Switch networks or play independently if both paths are blocked.

## What loads before a test

Tap the tracker status to see the active library and time from page load to the first successful check. When browser measurements are available, the dialog also shows the approximate model and runtime transfer size or confirms a browser cache hit. All tracking models and libraries load from this site. The startup check needs no camera or microphone access.

1. `loader.js` checks for WebGL, which MediaPipe uses for video input. If available, **MediaPipe Tasks Vision 0.10.21** loads its WebAssembly runtime and **Face Landmarker v1**.
2. The tracker must find 478 landmarks and 52 expression scores on a sample portrait, then clear the face on a blank frame. Neither frame affects scoring.
3. If WebGL is unavailable or MediaPipe fails during startup or live tracking, **LiteRT.js 2.6.0** runs the same model on the CPU using WebAssembly. It must pass the same checks.

If preparation fails, check your connection and tap **Retry tracker**. If the tracker is ready but the camera cannot start, check the site’s camera permission and close other apps using the camera. Web Audio starts only if you enable the mic.

## How scoring works

The game compares the mean smile and brow lift in the first second with later readings. A change of at least 25 points in one direction for 300 ms triggers “Bluff!”. Otherwise the game says “Truth!”. Blinks, head tilt, sound and pitch never determine the verdict. The result also describes the biggest expression shift it observed.

This is a party game. The thresholds are arbitrary. Facial expressions cannot establish truthfulness, love or intent. The percentages are expression strengths. Lighting, pose, glasses, camera quality and the particular face can change these readings.

## Run and test

The camera game in `dist/` includes its fonts, models and both inference runtimes. Serve JavaScript modules with a JavaScript MIME type and WebAssembly as `application/wasm`. Allow camera and microphone for the site's own origin. Invitation links require the app at the origin root and the same-origin `/api/challenge` endpoint described below.

- **Local camera.** From the repository root, run `python3 -m http.server 8080 --bind 127.0.0.1 --directory dist` and open [the local page](http://127.0.0.1:8080/). This static server cannot handle invitations. Use HTTPS on a phone.
- **Automated tests.** Run `node --test tests/*.test.mjs` with **Node 24**. Tests cover scoring, audio, model loading, fallback, startup measurements, cache fingerprints, live video and the invitation API. The API tests use in-memory SQLite.
- **Simulated devices.** Serve the repository root with `python3 -m http.server 8080 --bind 127.0.0.1` and open [the browser harness](http://127.0.0.1:8080/tests/browser/check.html). Wait for the stream status. It provides moving synthetic video, a 210 Hz tone and controls for face loss, denied camera access and phone width.
- **Invitations.** On staging, create a two-question challenge and open the invitation on another device. With consent, verify that only the host’s muted video reaches the guest. Check the countdown, camera shutdown and answer review. Submit a test summary and reopen the host report. Confirm that the invitation cannot display or overwrite the submission. Close the test challenge afterwards.

## Implementation and privacy

- `app.js` manages the camera, timer, prompts and memory-only history. `round.js` converts blendshape scores into readings and scores rounds.
- `visuals.js` maps video to the viewfinder, including cropping, mirroring and close-ups. `audio.js` uses local autocorrelation and RMS measurements.
- `cpu.js` runs the face detector, landmark and expression networks through LiteRT.js. It fixes the variable batch dimension to one in a temporary copy of the mesh model.
- Test footage and audio stay on the device. The only shared media is the host’s optional live video. The app does no recording or face recognition. Solo results stay in memory.
- For invitations, `exchange.js` encrypts aliases and questions in the browser with AES-GCM. After a player agrees to share, it encrypts their completion time, optional typed answers, game labels, expression peaks, observations and optional median pitch. The API receives encrypted data and separate proofs of access. The app never sends the link fragments to the API.
- Cloudflare D1 stores encrypted questions and submissions, hashes of access proofs and expiry times. A separate hourly quota uses a hash of the hour and source IP to limit challenge creation. The API checks expiry on every read and write and removes expired rows in batches as requests arrive.
- For WebRTC setup, D1 keeps the latest encrypted signalling message from each side. Each write expires after at most 120 seconds. Connected browsers refresh their messages. Saving the guest report clears both messages in the same database transaction. Deleting the invitation also deletes its messages.
- The generated preview portrait has a saved point map in `portrait.js`. Runtime licences and sources are in [vendor notices](dist/vendor/NOTICE.txt) and the [DM Sans licence](dist/assets/OFL.txt). The optional `sh scripts/fetch-model.sh` restores the pinned inference dependencies with SHA-256 verification.

## Usage and admin access

Analytics is optional. Under **Analytics settings**, an author can separately choose to share custom question wording. This shares a copy of the text with the site owner outside any encrypted invitation. Analytics excludes names, answers, readings, link fragments and media. Authors should avoid personal details. Contact-like text and links are filtered, but the app cannot recognise every kind of personal information.

The [admin page](https://love-lie-detector.pages.dev/admin) reports unique consenting browsers, visits, round starts, completions, invitations, live sessions, province counts and common questions. A browser ID rotates after 30 days. Counts use Johannesburg dates for the last 30 days. Province estimates come from the network and can be inaccurate. The usage tables keep daily counters and hashed browser IDs. Shared wording is counted separately by day without the browser hash or province. Older entries are removed when the service next receives traffic.

One solo camera start per question, or creation of a set of questions for two people, counts as questions asked. A guest never submits the host’s wording. Each question actually started counts separately as a round. The demo does not create round data. The dashboard lists up to 100 ranked texts. Counts can include opt-in custom questions whose wording remains private.

To approve an admin browser, open **/admin** on the device you control. In the private Cloudflare D1 console for this project, use its 64-character pending code in the following statement. Approve only a code verified on your own device.

```sql
INSERT OR REPLACE INTO usage_admins (digest,expires)
VALUES ('REPLACE_WITH_VERIFIED_DEVICE_CODE',(unixepoch()+2592000)*1000);
```

Choose **Check access**. The device cookie expires after 30 days. **Sign out** revokes that browser. To revoke an inaccessible device, delete its digest from `usage_admins`. The dashboard cannot approve itself.

The Love Lie Detector staging web stream uses GA4 measurement ID `G-J7N8C2VHZ6`. Google Analytics is separate from the private dashboard. Set `GA_MEASUREMENT_ID` in the Pages production environment to override the public measurement ID. If there is no valid ID, only the first-party counters operate. An opted-in browser loads a separate, fixed-address frame. It sends Google the game mode, event name and preset/custom category, with advertising features disabled. Exact text stays out of Google events.

## Cloudflare staging

Open [Love Lie Detector](https://love-lie-detector.pages.dev/) to try the app. Anyone with this link can access it. Search engines are asked to skip indexing.

Cloudflare Pages deploys from **main**. Use the repository root as the project root, set the build command to `node scripts/build.mjs` and the output directory to **build/**. Keep [the Pages Function](functions/api/challenge.js) in the root-level `functions/` directory. Automatic previews for other branches are disabled.

The build reads `dist/` and gives the app, assets, model and each runtime separate content fingerprints under `/static/`. Browsers can cache these files for one year. A UI change leaves unchanged model and runtime URLs intact. The browser revalidates the HTML on each visit. API responses use `private, no-store`.

Bind a D1 database to the Pages production environment as **DB** and redeploy after adding the binding. The function creates its tables and indexes on first use. Without the binding, the invitation service returns HTTP 503. Uploading only static assets omits the function.

Bind the private Worker’s **LiveRoom** Durable Object to Pages as **LIVE** for the optional relay. The separate Worker configuration keeps its public workers.dev route and preview URLs off so the account name stays out of the staging address.
