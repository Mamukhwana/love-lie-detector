# Love Lie Detector

A mobile-friendly, ten-second camera game. It follows one face with 478 landmarks, zooms in on eyes and lips and charts facial movement. An optional microphone adds pitch and sound level. No API key, server-side inference or account is required by the app.

## Play

1. Pick a prompt with shuffle or type a question using the pencil. Ask permission before including another person.
2. Select **Start camera**. If you want sound levels and pitch, tap **Mic off** before starting the test. **Try demo** uses a generated portrait and simulated data without permissions.
3. Select **Start test**. Relax for the first second, then answer. Keep one face in view. The timer pauses when the face disappears, and the app cancels the round after 15 seconds without a face.
4. The app stops the camera and optional microphone after the result. Use **History** to review or clear up to 20 summaries from the current tab.

## How scoring works

The game compares the mean smile and brow lift in the first second with later readings. A change of at least 25 points in one direction for 300 ms triggers “Bluff!”. Otherwise the game says “Truth!”. Blinks, head tilt, sound and pitch never determine the verdict. The result also describes the biggest expression shift it observed.

This is a party game. The thresholds are arbitrary. Facial expressions cannot establish truthfulness, love or intent. The percentages are expression strengths. Lighting, pose, glasses, camera quality and the particular face can change these readings.

## Run and test

The complete static site is in `dist/`, including its fonts, models and both inference runtimes. Use any HTTPS static host. All paths are relative so the app can live under a project subdirectory. Serve JavaScript modules with a JavaScript MIME type and WebAssembly as `application/wasm`. Allow camera and microphone for the site's own origin.

For a local test with Python 3, run `python3 -m http.server 8080 --bind 127.0.0.1 --directory dist` from the repository root and open [the local page](http://127.0.0.1:8080/). Use a secure HTTPS origin for testing on a phone. File URLs and insecure LAN HTTP pages do not support camera capture reliably.

Run `node --test tests/*.test.mjs` with Node 22.12+ for unit tests. For a manual integration check, serve the repository root on localhost with `python3 -m http.server 8080 --bind 127.0.0.1` and open [the browser harness](http://127.0.0.1:8080/tests/browser/check.html). Wait for the stream status before starting. It supplies moving synthetic video and a 210 Hz local tone, and offers controls for face loss, denied camera access and phone width. Deploy only `dist/`.

## Implementation and privacy

- `app.js` manages the camera, model lifecycle, timer, prompts and memory-only history. `round.js` converts blendshape scores into readings and scores rounds.
- `visuals.js` maps video to the viewfinder, including cropping, mirroring and close-ups. `audio.js` uses local autocorrelation and RMS measurements.
- MediaPipe Tasks Vision 0.10.21 runs the Face Landmarker v1 model. On browsers without WebGL, `cpu.js` runs the same detector, landmark and blendshape networks via LiteRT.js 2.6.0. It fixes the variable batch dimension to one in a temporary copy of the mesh model. Only the needed runtime loads when the camera starts.
- Camera frames, audio, custom prompts and summaries are not uploaded by this application. There is no recording, analytics, local storage or face recognition. The host still receives ordinary requests for static files. Camera and microphone access stop on page hide, stop or round completion.
- The generated preview portrait has a saved point map in `portrait.js`. Runtime licences and sources are in [vendor notices](dist/vendor/NOTICE.txt) and the [DM Sans licence](dist/assets/OFL.txt). The optional `sh scripts/fetch-model.sh` restores the pinned inference dependencies with SHA-256 verification.

## Cloudflare staging

Open [Love Lie Detector](https://love-lie-detector.pages.dev/) to try the app. Anyone with this link can access it. Search engines are asked to skip indexing.

Cloudflare Pages deploys the static files in **dist/** from **main** without a build step. Automatic previews for other branches are disabled. The separate Worker configuration keeps its public workers.dev route and preview URLs off so the account name stays out of the staging address.
