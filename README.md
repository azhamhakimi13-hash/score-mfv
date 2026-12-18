# SCORE MARATHON FACE VERIFICATION — setup guide (iPhone, beginner)

Experimental prototype. Read "Honest limits" below before using it at a real event.

## What you have

| File | What it does |
|---|---|
| `index.html` | The page (screens and buttons) |
| `styles.css` | How it looks on a phone |
| `db.js` | Local database (IndexedDB) on the phone |
| `face.js` | Face detection, face "descriptors", matching, camera |
| `ui.js` | Small helpers (pop-ups, CSV export) |
| `app.js` | The logic of every screen |
| `sw.js` | Makes the app open and work without internet |
| `manifest.webmanifest` | Lets you add the app to the Home Screen |
| `icon-180.png`, `icon-512.png` | App icon |

You do not need to edit any of these files. **Keep the file names exactly as they are.**

## Honest limits (please read)

1. **I could not test this on a real iPhone.** I tested the database, matching and export logic with automated checks in a simulated environment. I could **not** test the camera, the real face model, Safari or the offline mode. Expect to find bugs. Do a full practice run (see "Test before the event").
2. **The model is not inside the files.** My workspace has no internet, so I could not download the face model and put it in the folder. Instead the app downloads the face library and model (about 8 MB, from the jsDelivr CDN) **once**, saves them on the phone, and never needs the internet for faces afterwards. No face photo is ever sent anywhere; only the model *files* are downloaded. If you can bundle the files yourself, see "Optional: bundle the model yourself".
3. **No liveness detection, no anti-spoofing.** A photo or video of a person held to the camera may be accepted. Face matching is only a *suggestion*; a staff member always confirms the person (bib, ID, common sense). That is why the app has a **Confirm identity** step and a **Manual** mode.
4. **No sync between phones.** All data lives on one phone. Two medal desks with two phones cannot see each other's collections, so duplicates across phones are **not** detected. Use one phone per event, or one phone per separate group of runners.
5. **Face data is sensitive personal data.** Get explicit consent (the Register screen has a consent tick box), tell people how long you keep the data, and delete it afterwards (Settings → Delete ALL). Ask your organiser's data-protection contact whether local rules (for example Malaysia's PDPA) need anything more. I am not a lawyer.

## Part 1 — Put the app online (one time, needs Wi-Fi)

iPhone Safari only allows the camera and offline mode on a secure `https://` address, so the files must be hosted somewhere. The free, beginner-friendly way is **GitHub Pages**. Only the app files go online; participant data never does.

1. **Save all the files to your iPhone.** In this chat, open each file and save it to the **Files** app (Download / Save to Files). Put them all in one new folder, for example `score-mfv`. If iOS renames a file (for example `app 2.js`), delete it and save it again so the names are exact.
2. **Create a free GitHub account** at github.com in Safari and confirm your email.
3. Tap **+** → **New repository**. Name it `score-mfv`. Choose **Public** (free GitHub Pages needs this). Tap **Create repository**.
4. On the new empty repository page tap **uploading an existing file** (or **Add file → Upload files**). Tap **choose your files**, open your `score-mfv` folder, select **all** the files, and wait until they all appear in the list. Scroll down and tap **Commit changes**.
5. Go to **Settings** (repository settings; if you cannot see it, tap the **aA** icon in Safari's address bar and choose **Request Desktop Website**) → **Pages**. Under **Branch** choose `main` and `/ (root)`, then **Save**.
6. Wait 1 to 3 minutes and refresh. GitHub shows your address:
   `https://YOUR-USERNAME.github.io/score-mfv/`

If this is too fiddly on a phone, anyone with a laptop can do steps 2 to 6 in about five minutes.

## Part 2 — First start on the iPhone (needs Wi-Fi, one time)

1. Open your address in **Safari**. Allow nothing yet. The top banner says it is downloading the face model. **Keep the screen open and wait** until the banner disappears and the top-right label says **Online · Model ✓**.
2. Tap the **Share** button (square with arrow) → **Add to Home Screen** → **Add**.
3. **Close Safari and open the app from the new Home Screen icon.** On iPhone the Home Screen app keeps its own separate storage, so *always use the Home Screen app* and register people only there. The first time you open it, keep Wi-Fi on and wait for **Model ✓** again (it downloads the model once more for this copy).
4. Go to **Verify → Start camera** and tap **Allow** when iOS asks for camera access. (If you tapped "Don't Allow": iPhone **Settings → Safari → Camera**, on newer iOS **Settings → Apps → Safari → Camera**, choose Ask or Allow, then reopen the app.)
5. **Test offline now:** open **Settings** in the app and check "Offline files" says *saved*. Then turn on **Airplane Mode**, fully close the app (swipe it away), reopen it from the Home Screen, and confirm it still opens and shows **Model ✓**. If not, see Troubleshooting.

## Part 3 — Using the app

**Register tab** — type name and bib, tick the consent box, tap **Save & register face**. Tap **Start camera**, then capture 3 samples (straight, slightly left, slightly right). One person in the picture only. Then **Save face registration**. If the face looks like someone already registered, the app warns you about a possible double registration.

**Verify tab (at the medal desk)**
- **Face scan:** Start camera → ask the runner to look at the phone → **Scan face**. The app shows the closest registered person *and* the registered photo. You compare, then tap **Confirm identity**.
- **Manual:** search by bib or name, choose how you verified them (ID, bib/race pack…), tap **Confirm identity**. Manual verification is recorded as manual in the export.
- After **Confirm identity**: if the medal is not yet collected you see **Issue medal now**. If it **was already collected**, you get a red **DUPLICATE — DO NOT ISSUE** alert and the attempt is logged.

**Dashboard** — Registered, Face registered, Verified, Medal collected, Pending (= registered − collected), Duplicate attempts, a progress bar, and recent activity.

**People tab** — search and filter everyone, open a person to re-register their face, verify manually, **reset a medal** (to correct a mistake; logged), or delete them.

**Settings tab**
- **Match strictness** (default 0.50). Lower = stricter. If you see wrong people matched, lower it (try 0.45). If real runners are often "no match", raise it a little (0.55), but accept more risk of wrong matches.
- **Export:** participant records (CSV), activity log (CSV), full backup (JSON, includes face data). After tapping an export button, tap **Share / Save to Files** or **Download**.
- **Restore** a JSON backup (Merge or Replace).
- **Delete ALL** data.

## Test before the event (important)

1. Register yourself and 2 or 3 friends or family. Register one pair who look alike if you can.
2. Verify each person: note the "difference" numbers. Same person is usually clearly lower than different people.
3. Issue a medal, then try to collect again: you must get the red DUPLICATE alert.
4. **Spoof test:** hold a photo of a registered person to the camera. If it matches, that confirms there is no anti-spoofing. Decide whether manual checks at the desk are enough for you.
5. Try real conditions: sunlight, evening light, cap, glasses, mask, distance. Face recognition gets less reliable with strong shadows, masks, and sunglasses.
6. Export CSV and JSON, open the CSV, restore the JSON on a spare phone if you have one.
7. Airplane Mode test again with the full list.
8. Register the real number of people (or a realistic fake list) to check speed.

## Event-day tips

- Settings → Display & Brightness → **Auto-Lock → Never**, keep the phone charged, and turn off Low Power Mode. The camera stops when the screen locks.
- Export a **JSON backup every hour or so** and send it to yourself (AirDrop, email). iOS can clear web data in rare cases, and this is a prototype.
- Use the front camera in good light on the runner's face; stand so the sun is not behind them.
- Keep Manual mode ready for anyone the face scan cannot recognise.

## Troubleshooting

| Problem | What to do |
|---|---|
| Banner says model problem / **Model ✗** | Connect to Wi-Fi, tap **Try again**. If it repeats, tap **Clear offline files and download again**. |
| Camera does not start | Allow camera in iPhone Settings (see Part 2 step 4). Close other apps using the camera. Make sure the address starts with `https://`. |
| "No face found" | More light on the face, face the camera, move closer so the face fills the oval. |
| "Faces found: 2" | Only one person in the picture. |
| Works online but not offline | Re-open once while online and wait for **Model ✓**; Settings should say files are saved. Open from the Home Screen icon, not a Safari tab. |
| My registered people disappeared | You may have registered in a Safari tab and are now in the Home Screen app (or the reverse); they are separate copies. Restore from a JSON backup. |
| Updated files do not show | In `sw.js` change `score-mfv-shell-v1` to `v2` (and so on), upload again, and reopen the app twice while online. |

## Optional: bundle the model yourself

If you have a computer you can avoid the CDN download. Create two folders next to `index.html`:

- `vendor/face-api.js` — download `https://cdn.jsdelivr.net/npm/@vladmandic/face-api@1.7.15/dist/face-api.js`
- `models/` — download these files from `https://cdn.jsdelivr.net/npm/@vladmandic/face-api@1.7.15/model/`:
  `tiny_face_detector_model-weights_manifest.json`, `tiny_face_detector_model.bin`,
  `face_landmark_68_model-weights_manifest.json`, `face_landmark_68_model.bin`,
  `face_recognition_model-weights_manifest.json`, `face_recognition_model.bin`

Upload both folders with the other files. The app detects them automatically and uses them instead of the CDN. You must provide **both** the library and the models, not just one.

## Privacy summary

- Stored on the phone only: name, bib, consent flag, 3 face descriptors (128 numbers each), an optional small face photo (can be turned off in Settings), status and activity log.
- Nothing is uploaded. The only internet use is the one-time download of the library and model files.
- The JSON backup contains face data; the CSV files do not.
- Delete everything when the event is finished (Settings → Delete ALL).

Face library: `@vladmandic/face-api` 1.7.15 (a maintained fork of face-api.js), MIT licence.
