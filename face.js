'use strict';
/*
 * face.js — face detection, face "descriptors", matching and camera control.
 *
 * Uses the open-source face-api.js build by Vladimir Mandic (MIT licence,
 * @vladmandic/face-api 1.7.15), which runs fully inside the browser with
 * TensorFlow.js. NO cloud face API is used: photos never leave the phone.
 *
 * A "descriptor" is a list of 128 numbers describing a face. Two photos of
 * the same person give descriptors that are CLOSE together (small Euclidean
 * distance); different people give descriptors that are FAR apart.
 *
 * Where the library + model files come from (see README):
 *   1. If you put them in the folders  vendor/  and  models/  next to
 *      index.html, those are used ("local").
 *   2. Otherwise they are downloaded ONCE from the jsDelivr CDN and then
 *      saved on the phone in the browser's Cache Storage ("cdn"). After that
 *      the app never needs the internet for face recognition.
 */
const Face = (() => {
  const VERSION = '1.7.15';
  const CDN_BASE = 'https://cdn.jsdelivr.net/npm/@vladmandic/face-api@' + VERSION;
  // IMPORTANT: this name must match ASSET_CACHE in sw.js
  const ASSET_CACHE = 'score-mfv-assets-v1';
  const MANIFESTS = [
    'tiny_face_detector_model-weights_manifest.json',
    'face_landmark_68_model-weights_manifest.json',
    'face_recognition_model-weights_manifest.json',
  ];

  const MIN_FACE_RATIO = 0.22;   // face must be at least 22% of the picture width
  const MIN_SCORE = 0.5;         // detector confidence needed
  const AMBIGUITY_MARGIN = 0.04; // two people closer than this to each other = "ambiguous"

  let ready = false;
  let backend = '';
  let sources = null;

  function abs(rel) {
    return new URL(rel, location.href).href;
  }

  /* =====================================================================
   *  Where do the library and models come from?
   * ===================================================================== */

  async function resolveSources() {
    try {
      const res = await fetch(abs('models/' + MANIFESTS[0]), { cache: 'no-store' });
      if (res.ok) {
        await res.json(); // throws if the host returned a web page instead of JSON
        sources = { kind: 'local', libUrl: abs('vendor/face-api.js'), modelBase: abs('models') };
        return sources;
      }
    } catch (e) { /* not bundled locally — use the CDN */ }
    sources = {
      kind: 'cdn',
      libUrl: CDN_BASE + '/dist/face-api.js',
      modelBase: CDN_BASE + '/model',
    };
    return sources;
  }

  /* =====================================================================
   *  Offline storage of the library + model files (Cache Storage)
   * ===================================================================== */

  const Offline = (() => {
    function supported() {
      return 'caches' in window;
    }

    function shortName(url) {
      return url.split('/').pop();
    }

    async function download(url) {
      let res;
      try {
        res = await fetch(url, { cache: 'reload' });
      } catch (err) {
        throw new Error('Could not download ' + shortName(url) + '. Check your internet connection and try again.');
      }
      if (!res.ok) throw new Error('Could not download ' + shortName(url) + ' (server said ' + res.status + ').');
      return res;
    }

    /** Download everything once and store it on the phone. */
    async function prepare(src, onProgress) {
      if (!supported()) throw new Error('This browser cannot store files for offline use (Cache Storage is missing).');
      const cache = await caches.open(ASSET_CACHE);
      const report = (done, total, label) => { if (onProgress) onProgress(done, total, label); };

      // 1) the three small manifest files tell us which weight files to fetch
      const files = [];
      report(0, 1, 'Reading model list…');
      for (const name of MANIFESTS) {
        const url = src.modelBase + '/' + name;
        const res = await download(url);
        const copy = res.clone();
        await cache.put(url, res);
        const manifest = await copy.json();
        files.push(url);
        for (const group of manifest) {
          for (const p of group.paths) files.push(src.modelBase + '/' + p);
        }
      }
      const manifestCount = MANIFESTS.length;
      const shardUrls = files.filter((u) => !MANIFESTS.some((m) => u.endsWith('/' + m)));
      const total = 1 + manifestCount + shardUrls.length;
      let done = manifestCount;

      // 2) the weight files (the model itself, about 6.5 MB)
      for (const url of shardUrls) {
        report(done, total, 'Downloading face model (' + (done - manifestCount + 1) + ' of ' + shardUrls.length + ')…');
        const res = await download(url);
        await cache.put(url, res);
        done++;
      }

      // 3) the library
      report(done, total, 'Downloading face library…');
      const lib = await download(src.libUrl);
      await cache.put(src.libUrl, lib);
      done++;
      report(done, total, 'Done');
    }

    /** True only if every needed file is already saved on this device. */
    async function isPrepared(src) {
      if (!supported()) return false;
      try {
        const cache = await caches.open(ASSET_CACHE);
        if (!(await cache.match(src.libUrl, { ignoreVary: true }))) return false;
        for (const name of MANIFESTS) {
          const url = src.modelBase + '/' + name;
          const res = await cache.match(url, { ignoreVary: true });
          if (!res) return false;
          const manifest = await res.clone().json();
          for (const group of manifest) {
            for (const p of group.paths) {
              if (!(await cache.match(src.modelBase + '/' + p, { ignoreVary: true }))) return false;
            }
          }
        }
        return true;
      } catch (e) {
        return false;
      }
    }

    async function clear() {
      if (supported()) await caches.delete(ASSET_CACHE);
    }

    return { supported, prepare, isPrepared, clear };
  })();

  /* =====================================================================
   *  Loading the library and the neural networks
   * ===================================================================== */

  function loadScript(url) {
    return new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = url;
      s.async = true;
      s.onload = () => resolve();
      s.onerror = () => {
        s.remove();
        reject(new Error('Could not load the face library. If you are offline, it must be downloaded once first.'));
      };
      document.head.appendChild(s);
    });
  }

  async function selectBackend(preferCpu) {
    const tf = window.faceapi.tf;
    if (!preferCpu) {
      try {
        const ok = await tf.setBackend('webgl');
        await tf.ready();
        if (ok !== false && tf.getBackend() === 'webgl') {
          backend = 'webgl';
          return;
        }
      } catch (e) { /* fall back to cpu below */ }
    }
    await tf.setBackend('cpu');
    await tf.ready();
    backend = tf.getBackend();
  }

  async function loadNets(src, preferCpu) {
    await selectBackend(preferCpu);
    const nets = [faceapi.nets.tinyFaceDetector, faceapi.nets.faceLandmark68Net, faceapi.nets.faceRecognitionNet];
    nets.forEach((n) => { try { n.dispose(); } catch (e) { /* not loaded yet */ } });
    await faceapi.nets.tinyFaceDetector.loadFromUri(src.modelBase);
    await faceapi.nets.faceLandmark68Net.loadFromUri(src.modelBase);
    await faceapi.nets.faceRecognitionNet.loadFromUri(src.modelBase);
  }

  async function load(src) {
    ready = false;
    if (!window.faceapi) await loadScript(src.libUrl);
    if (!window.faceapi) throw new Error('The face library did not start correctly.');
    try {
      await loadNets(src, false);
    } catch (err) {
      // Some phones fail with the GPU backend; try the slower but safer CPU backend.
      await loadNets(src, true);
    }
    ready = true;
  }

  async function switchToCpu() {
    ready = false;
    await loadNets(sources, true);
    ready = true;
  }

  /* =====================================================================
   *  Analysing a camera picture
   * ===================================================================== */

  function detect(video) {
    const opts = new faceapi.TinyFaceDetectorOptions({ inputSize: 416, scoreThreshold: MIN_SCORE });
    return faceapi.detectAllFaces(video, opts).withFaceLandmarks().withFaceDescriptors();
  }

  function makeThumb(video, box) {
    const vw = video.videoWidth;
    const vh = video.videoHeight;
    const side = Math.min(Math.max(box.width, box.height) * 1.6, vw, vh);
    const cx = box.x + box.width / 2;
    const cy = box.y + box.height / 2;
    const sx = Math.max(0, Math.min(vw - side, cx - side / 2));
    const sy = Math.max(0, Math.min(vh - side, cy - side / 2));
    const canvas = document.createElement('canvas');
    canvas.width = 112;
    canvas.height = 112;
    canvas.getContext('2d').drawImage(video, sx, sy, side, side, 0, 0, 112, 112);
    return canvas.toDataURL('image/jpeg', 0.7);
  }

  /**
   * Look at the current camera picture. Returns either
   *   { ok:true, descriptor:[128 numbers], score, thumb }
   * or
   *   { ok:false, code, message }   (a problem the person can fix)
   * Throws only for real technical failures.
   */
  async function analyze(video) {
    if (!ready) throw new Error('The face model is not loaded yet.');
    if (!video || !video.videoWidth || video.readyState < 2) {
      throw new Error('The camera picture is not ready yet. Wait a second and try again.');
    }
    let results;
    try {
      results = await detect(video);
    } catch (err) {
      if (backend !== 'cpu') {
        await switchToCpu();
        results = await detect(video);
      } else {
        throw err;
      }
    }
    if (results.length === 0) {
      return { ok: false, code: 'no_face', message: 'No face found. Face the camera, make sure there is good light on your face, and try again.' };
    }
    if (results.length > 1) {
      return { ok: false, code: 'multiple', message: results.length + ' faces found. Only ONE person may be in front of the camera.' };
    }
    const r = results[0];
    const box = r.detection.box;
    const vw = video.videoWidth;
    const vh = video.videoHeight;
    if (box.width / vw < MIN_FACE_RATIO) {
      return { ok: false, code: 'too_small', message: 'The face is too far away. Move closer so the face fills the oval.' };
    }
    if (box.x < -0.03 * vw || box.y < -0.03 * vh || box.x + box.width > 1.03 * vw || box.y + box.height > 1.03 * vh) {
      return { ok: false, code: 'cut_off', message: 'Part of the face is outside the picture. Move back a little and keep the whole face in view.' };
    }
    return {
      ok: true,
      descriptor: Array.from(r.descriptor),
      score: r.detection.score,
      thumb: makeThumb(video, box),
    };
  }

  /* =====================================================================
   *  Matching
   * ===================================================================== */

  function distance(a, b) {
    if (!a || !b || a.length !== b.length) return Infinity;
    let sum = 0;
    for (let i = 0; i < a.length; i++) {
      const d = a[i] - b[i];
      sum += d * d;
    }
    return Math.sqrt(sum);
  }

  /**
   * queries      : array of descriptors (one for a scan, several when checking
   *                a new registration)
   * participants : records that have stored descriptors
   * Returns rows [{participant, distance}] sorted closest-first. The distance
   * for a participant is the smallest distance over all stored/query pairs.
   */
  function rank(queries, participants) {
    const rows = [];
    for (const p of participants) {
      if (!p.descriptors || !p.descriptors.length) continue;
      let best = Infinity;
      for (const q of queries) {
        for (const d of p.descriptors) {
          const dist = distance(q, d);
          if (dist < best) best = dist;
        }
      }
      rows.push({ participant: p, distance: best });
    }
    rows.sort((a, b) => a.distance - b.distance);
    return rows;
  }

  /**
   * Turn a ranked list into a decision:
   *   match      : one clear closest person within the threshold
   *   ambiguous  : two or more people are within the threshold and almost equally close
   *   no_match   : nobody is close enough
   *   no_records : nobody has a registered face
   */
  function decide(rows, threshold) {
    const candidates = rows.slice(0, 3);
    if (!rows.length) return { status: 'no_records', candidates };
    const top = rows[0];
    if (top.distance > threshold) return { status: 'no_match', candidates };
    const second = rows[1];
    if (second && second.distance <= threshold && second.distance - top.distance < AMBIGUITY_MARGIN) {
      return { status: 'ambiguous', candidates };
    }
    return { status: 'match', best: top, candidates };
  }

  /* =====================================================================
   *  Camera
   * ===================================================================== */

  async function startCamera(video) {
    if (!window.isSecureContext) {
      const e = new Error('insecure');
      e.name = 'InsecureContext';
      throw e;
    }
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      const e = new Error('no getUserMedia');
      e.name = 'NotSupportedError';
      throw e;
    }
    stopCamera(video);
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: { facingMode: 'user', width: { ideal: 1280 }, height: { ideal: 720 } },
    });
    try {
      video.muted = true;
      video.setAttribute('playsinline', '');
      video.srcObject = stream;
      await video.play();
      if (!video.videoWidth) {
        await new Promise((resolve, reject) => {
          const t = setTimeout(() => reject(new Error('The camera did not start in time.')), 8000);
          video.addEventListener('loadedmetadata', () => { clearTimeout(t); resolve(); }, { once: true });
        });
      }
    } catch (err) {
      stopCamera(video);
      throw err;
    }
  }

  function stopCamera(video) {
    if (video && video.srcObject) {
      video.srcObject.getTracks().forEach((t) => t.stop());
      video.srcObject = null;
    }
  }

  function describeCameraError(err) {
    const name = err && err.name;
    switch (name) {
      case 'NotAllowedError':
      case 'SecurityError':
        return 'Camera permission was refused. On iPhone open Settings › Safari › Camera (on newer iOS: Settings › Apps › Safari › Camera), choose Ask or Allow, then reload the app and tap Allow.';
      case 'NotFoundError':
      case 'DevicesNotFoundError':
        return 'No camera was found on this device.';
      case 'NotReadableError':
      case 'TrackStartError':
        return 'The camera is being used by another app. Close other apps that use the camera and try again.';
      case 'OverconstrainedError':
        return 'The front camera could not start with the requested settings.';
      case 'InsecureContext':
        return 'The camera only works on a secure page. Open the app from its https:// address.';
      case 'NotSupportedError':
        return 'This browser does not support camera access. Use Safari on iPhone.';
      default:
        return 'The camera could not be started' + (err && err.message ? ' (' + err.message + ')' : '') + '.';
    }
  }

  return {
    VERSION,
    Offline,
    resolveSources,
    load,
    isReady: () => ready,
    getBackend: () => backend,
    getSources: () => sources,
    analyze,
    distance,
    rank,
    decide,
    startCamera,
    stopCamera,
    describeCameraError,
  };
})();
