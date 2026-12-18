'use strict';
/*
 * app.js — the screens and behaviour of SCORE MARATHON FACE VERIFICATION.
 * Depends on db.js, face.js and ui.js (loaded first by index.html).
 */
(function () {
  const { el, toast, openModal, confirmDialog, fmtDateTime, fmtStamp, fileStamp, initials, toCsv,
    makeFile, canShareFile, shareFile, downloadFile } = UI;
  const $ = (id) => document.getElementById(id);

  const SAMPLES_REQUIRED = 3;
  const DEFAULT_SETTINGS = { threshold: 0.5, storeThumbs: true };
  const ENROLL_HINTS = [
    'Sample 1: look straight at the camera. Good light on the face, no sunglasses, no cap.',
    'Sample 2: turn your head a little to the LEFT, still looking at the camera.',
    'Sample 3: turn your head a little to the RIGHT, still looking at the camera.',
    'All samples captured. Check the photos, then save.',
  ];

  const state = {
    settings: Object.assign({}, DEFAULT_SETTINGS),
    participants: [],
    view: 'dashboard',
    model: { status: 'idle', message: '' },   // idle | loading | ready | error
    progress: null,                            // { done, total, label } while downloading
    offline: { prepared: false, swActive: false, swError: '' },
    enroll: null,                              // { id, samples, busy, returnTo }
    verifyBusy: false,
    persisted: null,
    pendingExport: null,
    dbOk: false,
  };

  /* =====================================================================
   *  Small helpers
   * ===================================================================== */

  function chip(text, kind) {
    return el('span', { class: 'chip ' + (kind || ''), text });
  }

  function personChips(p) {
    return el('div', { class: 'chips' },
      p.descriptors.length ? chip('Face ✓', 'good') : chip('No face', 'warn'),
      p.verified ? chip('Verified', 'good') : chip('Not verified'),
      p.medalStatus === 'collected' ? chip('Medal collected', 'good') : chip('Medal pending', 'warn'),
      p.duplicateAttempts ? chip('Duplicate ×' + p.duplicateAttempts, 'bad') : null);
  }

  function avatar(p, large) {
    const cls = 'avatar' + (large ? ' large' : '');
    return p.thumb
      ? el('img', { class: cls, src: p.thumb, alt: 'Registered photo of ' + p.name })
      : el('div', { class: cls + ' initials', text: initials(p.name) });
  }

  function findParticipant(id) {
    return state.participants.find((p) => p.id === id) || null;
  }

  function showError(node, message) {
    node.textContent = message;
    node.classList.remove('hidden');
  }

  function hideError(node) {
    node.textContent = '';
    node.classList.add('hidden');
  }

  function setDisabled(ids, disabled) {
    ids.forEach((id) => { $(id).disabled = disabled; });
  }

  function setCameraBox(boxId, on) {
    $(boxId).classList.toggle('on', on);
  }

  function cameraOn(videoId) {
    return !!$(videoId).srcObject;
  }

  async function refreshData() {
    state.participants = await DB.getAllParticipants();
  }

  async function saveSettings() {
    try {
      await DB.setMeta('settings', state.settings);
    } catch (err) {
      toast('Could not save settings: ' + err.message, 'bad');
    }
  }

  /* =====================================================================
   *  Navigation
   * ===================================================================== */

  function stopAllCameras() {
    stopEnrollCamera();
    stopVerifyCamera();
  }

  function showView(name) {
    if (state.view === 'enroll' && name !== 'enroll') {
      stopEnrollCamera();
      state.enroll = null;
    }
    if (state.view === 'verify' && name !== 'verify') stopVerifyCamera();
    state.view = name;
    document.querySelectorAll('.view').forEach((v) => v.classList.toggle('active', v.id === 'view-' + name));
    const tabName = name === 'enroll' ? 'register' : name;
    document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('active', t.dataset.view === tabName));
    window.scrollTo(0, 0);
    if (name === 'dashboard') renderDashboard();
    if (name === 'people') renderPeople();
    if (name === 'settings') renderSettings();
  }

  function bindNavigation() {
    document.querySelectorAll('.tab').forEach((t) => {
      t.addEventListener('click', () => showView(t.dataset.view));
    });
  }

  /* =====================================================================
   *  Status pill, banner, system status
   * ===================================================================== */

  function renderStatus() {
    const online = navigator.onLine;
    const modelText = state.model.status === 'ready' ? 'Model ✓' : state.model.status === 'loading' ? 'Model…' : 'Model ✗';
    $('statusPill').textContent = (online ? 'Online' : 'Offline') + ' · ' + modelText;
    renderBanner();
    renderSystemStatus();
  }

  function renderBanner() {
    const b = $('banner');
    b.replaceChildren();
    b.className = 'banner';
    const m = state.model;
    if (!state.dbOk) {
      b.classList.add('bad');
      b.append(el('strong', { text: 'Local database unavailable. ' }), m.message || 'Reload the app. If this keeps happening, turn off Private Browsing.');
      return;
    }
    if (m.status === 'loading') {
      b.append(el('div', { text: m.message || 'Preparing the face model…' }));
      if (state.progress && state.progress.total) {
        const pct = Math.round((state.progress.done / state.progress.total) * 100);
        b.append(el('div', { class: 'progress' }, el('div', { class: 'bar', style: 'width:' + pct + '%' })));
        b.append(el('div', { class: 'hint', text: state.progress.label }));
      }
      return;
    }
    if (m.status === 'error') {
      b.classList.add('bad');
      b.append(
        el('div', { text: m.message }),
        el('button', { class: 'btn', type: 'button', text: 'Try again', onclick: () => initFace(false) }),
        el('button', { class: 'btn', type: 'button', text: 'Clear offline files and download again', onclick: () => initFace(true) }));
      return;
    }
    b.classList.add('hidden');
  }

  function renderSystemStatus() {
    const list = $('systemStatus');
    if (!list) return;
    const s = state.settings;
    const rows = [
      ['Network', navigator.onLine ? 'Online' : 'Offline', navigator.onLine ? 'ok' : 'warn-text'],
      ['Face model', state.model.status === 'ready' ? 'Ready (' + Face.getBackend() + ')' : state.model.status === 'loading' ? 'Loading…' : 'Not loaded', state.model.status === 'ready' ? 'ok' : 'bad-text'],
      ['Offline files', state.offline.prepared ? 'Saved on this device' : 'Not saved yet', state.offline.prepared ? 'ok' : 'warn-text'],
      ['Offline app', state.offline.swActive ? 'Active' : 'Not active yet', state.offline.swActive ? 'ok' : 'warn-text'],
      ['Local database', state.dbOk ? 'Working' : 'Unavailable', state.dbOk ? 'ok' : 'bad-text'],
      ['Match strictness', s.threshold.toFixed(2), ''],
    ];
    list.replaceChildren(...rows.map(([k, v, cls]) => el('li', null, el('span', { text: k }), el('span', { class: cls, text: v }))));
  }

  /* =====================================================================
   *  Face model + offline setup
   * ===================================================================== */

  async function registerServiceWorker() {
    if (!('serviceWorker' in navigator)) {
      state.offline.swError = 'This browser does not support offline apps.';
      return;
    }
    try {
      await navigator.serviceWorker.register('sw.js');
      await navigator.serviceWorker.ready;
      if (!navigator.serviceWorker.controller) {
        await new Promise((resolve) => {
          const timer = setTimeout(resolve, 3000);
          navigator.serviceWorker.addEventListener('controllerchange', () => { clearTimeout(timer); resolve(); }, { once: true });
        });
      }
      state.offline.swActive = !!navigator.serviceWorker.controller;
    } catch (err) {
      state.offline.swError = err.message;
    }
  }

  async function initFace(forceDownload) {
    state.model = { status: 'loading', message: 'Preparing the face model…' };
    state.progress = null;
    renderStatus();
    try {
      if (forceDownload) await Face.Offline.clear();
      const src = await Face.resolveSources();
      let prepared = await Face.Offline.isPrepared(src);
      if (!prepared) {
        if (!navigator.onLine) {
          throw new Error('First-time setup needs the internet once. Connect to Wi-Fi or mobile data, then tap "Try again". (About 8 MB are downloaded and kept on this phone.)');
        }
        state.model.message = 'First-time setup: downloading the face model (about 8 MB). Keep this screen open.';
        await Face.Offline.prepare(src, (done, total, label) => {
          state.progress = { done, total, label };
          renderBanner();
          updatePrepareBar();
        });
        prepared = true;
      }
      state.offline.prepared = prepared;
      state.progress = null;
      state.model = { status: 'loading', message: 'Loading the face model into memory…' };
      renderStatus();
      await Face.load(src);
      state.model = { status: 'ready', message: '' };
      toast('Face model ready. Works offline now.', 'good');
    } catch (err) {
      console.error(err);
      state.progress = null;
      state.model = { status: 'error', message: 'Face model problem: ' + err.message };
    }
    renderStatus();
    updatePrepareBar();
    if (state.view === 'settings') renderSettings();
  }

  function updatePrepareBar() {
    const wrap = $('prepareProgress');
    if (state.progress && state.progress.total) {
      wrap.classList.remove('hidden');
      $('prepareBar').style.width = Math.round((state.progress.done / state.progress.total) * 100) + '%';
    } else {
      wrap.classList.add('hidden');
    }
  }

  /* =====================================================================
   *  Dashboard
   * ===================================================================== */

  function computeStats(list) {
    const registered = list.length;
    const collected = list.filter((p) => p.medalStatus === 'collected').length;
    return {
      registered,
      face: list.filter((p) => p.descriptors.length > 0).length,
      verified: list.filter((p) => p.verified).length,
      collected,
      pending: registered - collected,
      duplicates: list.reduce((sum, p) => sum + (p.duplicateAttempts || 0), 0),
    };
  }

  async function renderDashboard() {
    const s = computeStats(state.participants);
    $('statRegistered').textContent = s.registered;
    $('statFace').textContent = s.face;
    $('statVerified').textContent = s.verified;
    $('statCollected').textContent = s.collected;
    $('statPending').textContent = s.pending;
    $('statDuplicates').textContent = s.duplicates;
    const pct = s.registered ? Math.round((s.collected / s.registered) * 100) : 0;
    $('collectBar').style.width = pct + '%';
    $('progressText').textContent = pct + '% (' + s.collected + ' of ' + s.registered + ')';
    renderSystemStatus();
    try {
      const events = await DB.getRecentEvents(12);
      $('activityList').replaceChildren(...(events.length
        ? events.map((e) => el('li', { class: e.type === 'duplicate_attempt' ? 'dup' : '' },
          el('time', { text: fmtDateTime(e.ts) }), e.message || e.type))
        : [el('li', { class: 'hint', text: 'No activity yet.' })]));
    } catch (err) {
      $('activityList').replaceChildren(el('li', { class: 'error', text: 'Could not read the activity log: ' + err.message }));
    }
  }

  /* =====================================================================
   *  Register
   * ===================================================================== */

  function bindRegister() {
    $('regSaveFace').addEventListener('click', () => submitRegistration(true));
    $('regSaveOnly').addEventListener('click', () => submitRegistration(false));
    $('registerForm').addEventListener('submit', (e) => { e.preventDefault(); submitRegistration(true); });
  }

  async function submitRegistration(goToFace) {
    const errBox = $('registerError');
    hideError(errBox);
    const name = DB.normalizeName($('regName').value);
    const bib = DB.normalizeBib($('regBib').value);
    const consent = $('regConsent').checked;
    const problem = DB.validateRegistration({ name, bib, consent });
    if (problem) {
      showError(errBox, problem);
      return;
    }
    setDisabled(['regSaveFace', 'regSaveOnly'], true);
    try {
      const p = await DB.addParticipant({ name, bib, consent });
      await refreshData();
      $('registerForm').reset();
      toast('Registered #' + p.bib + ' ' + p.name, 'good');
      if (goToFace) startEnroll(p.id, 'register');
    } catch (err) {
      showError(errBox, err.message);
    } finally {
      setDisabled(['regSaveFace', 'regSaveOnly'], false);
    }
  }

  /* =====================================================================
   *  Face registration (enrolment)
   * ===================================================================== */

  function bindEnroll() {
    $('enrollStart').addEventListener('click', startEnrollCamera);
    $('enrollCapture').addEventListener('click', captureEnrollSample);
    $('enrollSave').addEventListener('click', saveEnrollment);
    $('enrollRetake').addEventListener('click', () => {
      if (!state.enroll) return;
      state.enroll.samples = [];
      hideError($('enrollError'));
      updateEnrollUI();
    });
    $('enrollCancel').addEventListener('click', () => {
      const back = state.enroll ? state.enroll.returnTo : 'register';
      showView(back);
    });
  }

  function startEnroll(participantId, returnTo) {
    const p = findParticipant(participantId);
    if (!p) {
      toast('Participant not found.', 'bad');
      return;
    }
    state.enroll = { id: p.id, samples: [], busy: false, returnTo: returnTo || 'people' };
    $('enrollWho').replaceChildren(
      el('div', { class: 'row' }, avatar(p, false),
        el('div', null,
          el('div', { class: 'name', text: p.name }),
          el('div', { class: 'bib', text: 'Bib #' + p.bib }))),
      p.descriptors.length ? el('p', { class: 'hint', text: 'This participant already has a face registered. Saving will replace it.' }) : null);
    hideError($('enrollError'));
    showView('enroll');
    updateEnrollUI();
  }

  function updateEnrollUI() {
    const s = state.enroll;
    if (!s) return;
    const n = s.samples.length;
    const camOn = cameraOn('enrollVideo');
    setCameraBox('enrollCameraBox', camOn);
    $('enrollStart').classList.toggle('hidden', camOn);
    $('enrollCapture').classList.toggle('hidden', !camOn || n >= SAMPLES_REQUIRED);
    $('enrollCapture').textContent = 'Capture sample ' + Math.min(n + 1, SAMPLES_REQUIRED) + ' of ' + SAMPLES_REQUIRED;
    $('enrollRetake').classList.toggle('hidden', n === 0);
    $('enrollSave').classList.toggle('hidden', n < SAMPLES_REQUIRED);
    $('enrollHint').textContent = ENROLL_HINTS[Math.min(n, SAMPLES_REQUIRED)];
    const slots = [];
    for (let i = 0; i < SAMPLES_REQUIRED; i++) {
      slots.push(s.samples[i]
        ? el('div', { class: 'slot' }, el('img', { src: s.samples[i].thumb, alt: 'Sample ' + (i + 1) }))
        : el('div', { class: 'slot', text: String(i + 1) }));
    }
    $('enrollSamples').replaceChildren(...slots);
  }

  async function startEnrollCamera() {
    hideError($('enrollError'));
    setDisabled(['enrollStart'], true);
    try {
      await Face.startCamera($('enrollVideo'));
    } catch (err) {
      showError($('enrollError'), Face.describeCameraError(err));
    } finally {
      setDisabled(['enrollStart'], false);
      updateEnrollUI();
    }
  }

  function stopEnrollCamera() {
    Face.stopCamera($('enrollVideo'));
    setCameraBox('enrollCameraBox', false);
  }

  async function captureEnrollSample() {
    const s = state.enroll;
    if (!s || s.busy) return;
    const errBox = $('enrollError');
    hideError(errBox);
    if (!Face.isReady()) {
      showError(errBox, 'The face model is not ready yet (' + (state.model.status === 'loading' ? 'still loading' : 'not loaded') + '). Wait for the top banner to disappear, or see Settings.');
      return;
    }
    s.busy = true;
    setDisabled(['enrollCapture', 'enrollSave'], true);
    $('enrollCapture').textContent = 'Analysing…';
    try {
      const r = await Face.analyze($('enrollVideo'));
      if (!r.ok) {
        showError(errBox, r.message);
        return;
      }
      if (s.samples.length) {
        const d = Face.distance(r.descriptor, s.samples[0].descriptor);
        if (d > state.settings.threshold) {
          showError(errBox, 'This picture looks like a different person than sample 1 (difference ' + d.toFixed(2) + '). Make sure only the participant is in front of the camera, then try again.');
          return;
        }
      }
      s.samples.push(r);
    } catch (err) {
      showError(errBox, 'Face analysis failed: ' + err.message);
    } finally {
      s.busy = false;
      setDisabled(['enrollCapture', 'enrollSave'], false);
      updateEnrollUI();
    }
  }

  async function saveEnrollment() {
    const s = state.enroll;
    if (!s || s.busy || s.samples.length < SAMPLES_REQUIRED) return;
    const p = findParticipant(s.id);
    if (!p) {
      showError($('enrollError'), 'This participant no longer exists.');
      return;
    }
    s.busy = true;
    setDisabled(['enrollSave', 'enrollCapture'], true);
    try {
      // Warn if this face already belongs to someone else (possible double registration).
      const others = state.participants.filter((x) => x.id !== p.id);
      const decision = Face.decide(Face.rank(s.samples.map((x) => x.descriptor), others), state.settings.threshold);
      let warned = null;
      if (decision.status === 'match' || decision.status === 'ambiguous') {
        const c = decision.candidates[0];
        const go = await confirmDialog({
          title: 'Possible duplicate registration',
          message: 'This face is very similar to #' + c.participant.bib + ' ' + c.participant.name + ' (difference ' + c.distance.toFixed(2) + ').\n' +
            'Either the same person is registered twice, or two different people look alike. Save anyway?',
          confirmText: 'Save anyway',
          cancelText: 'Go back',
          danger: true,
        });
        if (!go) return;
        warned = c;
      }
      const thumb = state.settings.storeThumbs ? s.samples[0].thumb : null;
      await DB.saveFace(p.id, s.samples.map((x) => x.descriptor), thumb);
      if (warned) {
        await DB.logEvent({
          type: 'duplicate_face_warning', participantId: p.id, bib: p.bib, name: p.name,
          message: 'Face similar to #' + warned.participant.bib + ' ' + warned.participant.name + ' (' + warned.distance.toFixed(2) + ') — saved anyway for #' + p.bib,
        });
      }
      await refreshData();
      toast('Face saved for #' + p.bib + ' ' + p.name, 'good');
      const back = s.returnTo;
      showView(back);
    } catch (err) {
      showError($('enrollError'), 'Could not save the face: ' + err.message);
    } finally {
      if (state.enroll) {
        state.enroll.busy = false;
        setDisabled(['enrollSave', 'enrollCapture'], false);
      }
    }
  }

  /* =====================================================================
   *  Verify + medal
   * ===================================================================== */

  function bindVerify() {
    $('modeFace').addEventListener('click', () => setVerifyMode('face'));
    $('modeManual').addEventListener('click', () => setVerifyMode('manual'));
    $('verifyStart').addEventListener('click', startVerifyCamera);
    $('verifyStop').addEventListener('click', stopVerifyCamera);
    $('verifyScan').addEventListener('click', scanFace);
    $('manualSearch').addEventListener('input', renderManualResults);
  }

  function setVerifyMode(mode) {
    $('modeFace').classList.toggle('active', mode === 'face');
    $('modeManual').classList.toggle('active', mode === 'manual');
    $('facePanel').classList.toggle('hidden', mode !== 'face');
    $('manualPanel').classList.toggle('hidden', mode !== 'manual');
    $('verifyResult').replaceChildren();
    if (mode === 'manual') {
      stopVerifyCamera();
      renderManualResults();
    }
  }

  function updateVerifyUI() {
    const on = cameraOn('verifyVideo');
    setCameraBox('verifyCameraBox', on);
    $('verifyStart').classList.toggle('hidden', on);
    $('verifyScan').classList.toggle('hidden', !on);
    $('verifyStop').classList.toggle('hidden', !on);
  }

  async function startVerifyCamera() {
    setDisabled(['verifyStart'], true);
    try {
      await Face.startCamera($('verifyVideo'));
      $('verifyResult').replaceChildren();
    } catch (err) {
      showVerifyNotice(Face.describeCameraError(err), 'bad');
    } finally {
      setDisabled(['verifyStart'], false);
      updateVerifyUI();
    }
  }

  function stopVerifyCamera() {
    Face.stopCamera($('verifyVideo'));
    updateVerifyUI();
  }

  function showVerifyNotice(message, kind, extra) {
    $('verifyResult').replaceChildren(el('div', { class: 'notice ' + (kind || '') , text: message }), extra || null);
  }

  async function scanFace() {
    if (state.verifyBusy) return;
    if (!Face.isReady()) {
      showVerifyNotice('The face model is not ready yet (' + (state.model.status === 'loading' ? 'still loading' : 'not loaded') + '). You can use Manual verification meanwhile.', 'warn');
      return;
    }
    const enrolled = state.participants.filter((p) => p.descriptors.length);
    if (!enrolled.length) {
      showVerifyNotice('No participant has a registered face yet. Register faces first, or use Manual verification.', 'warn');
      return;
    }
    state.verifyBusy = true;
    setDisabled(['verifyScan'], true);
    $('verifyScan').textContent = 'Analysing…';
    showVerifyNotice('Analysing face…', '');
    try {
      const r = await Face.analyze($('verifyVideo'));
      if (!r.ok) {
        showVerifyNotice(r.message, 'warn');
        return;
      }
      const decision = Face.decide(Face.rank([r.descriptor], enrolled), state.settings.threshold);
      if (decision.status === 'no_match' || decision.status === 'ambiguous') {
        const top = decision.candidates[0];
        DB.logEvent({
          type: 'scan_' + decision.status,
          message: decision.status === 'no_match'
            ? 'Face scan: no registered face matched (closest difference ' + top.distance.toFixed(2) + ')'
            : 'Face scan: several similar faces, staff chose manually',
        }).catch(() => {});
      }
      renderScanDecision(decision);
    } catch (err) {
      showVerifyNotice('Face scan failed: ' + err.message, 'bad');
    } finally {
      state.verifyBusy = false;
      setDisabled(['verifyScan'], false);
      $('verifyScan').textContent = 'Scan face';
    }
  }

  function candidateButton(row, ctxFactory) {
    const p = row.participant;
    return el('button', {
      class: 'person', type: 'button',
      onclick: () => renderCandidate(p, ctxFactory(row)),
    }, avatar(p, false),
    el('div', { class: 'meta' },
      el('div', { class: 'name', text: p.name }),
      el('div', { class: 'bib', text: 'Bib #' + p.bib + ' · difference ' + row.distance.toFixed(2) }),
      personChips(p)));
  }

  function renderScanDecision(decision) {
    const root = $('verifyResult');
    const th = state.settings.threshold;
    if (decision.status === 'match') {
      const row = decision.best;
      renderCandidate(row.participant, {
        method: 'face', distance: row.distance, note: '',
        banner: 'Possible match — difference ' + row.distance.toFixed(2) + ' (limit ' + th.toFixed(2) + '; lower is closer). A face match is only a suggestion: compare the person with the photo and bib before confirming.',
      });
      return;
    }
    if (decision.status === 'ambiguous') {
      root.replaceChildren(
        el('div', { class: 'notice warn', text: 'Two or more registered people look similar to this face. Check bib/ID and choose the right person.' }),
        ...decision.candidates.map((row) => candidateButton(row, (r) => ({
          method: 'manual', distance: null, note: 'chosen from similar face candidates (difference ' + r.distance.toFixed(2) + ')',
          banner: 'Chosen manually from similar candidates. Verify with bib / ID.',
        }))));
      return;
    }
    // no_match
    root.replaceChildren(
      el('div', { class: 'notice bad', text: 'No registered face matched (limit ' + th.toFixed(2) + '). Try again with better light, or use Manual verification. Closest records are listed below for reference only — they were NOT matched.' }),
      ...decision.candidates.map((row) => candidateButton(row, (r) => ({
        method: 'manual', distance: null, note: 'chosen after failed face scan (closest difference ' + r.distance.toFixed(2) + ')',
        banner: 'The face scan did NOT match this person. Only continue if you have checked their ID/bib yourself.',
      }))),
      el('button', { class: 'btn', type: 'button', text: 'Search manually instead', onclick: () => setVerifyMode('manual') }));
  }

  /* ----- manual search ----- */

  function renderManualResults() {
    const q = $('manualSearch').value.trim().toLowerCase();
    const list = $('manualResults');
    if (!q) {
      list.replaceChildren(el('li', { class: 'hint', text: 'Type a name or bib number.' }));
      return;
    }
    const hits = state.participants.filter((p) => p.bib.toLowerCase().startsWith(q) || p.name.toLowerCase().includes(q)).slice(0, 15);
    if (!hits.length) {
      list.replaceChildren(el('li', { class: 'hint', text: 'No participant found.' }));
      return;
    }
    list.replaceChildren(...hits.map((p) => el('li', null,
      el('button', {
        class: 'person', type: 'button',
        onclick: () => renderCandidate(p, { method: 'manual', distance: null, note: '', banner: '' }),
      }, avatar(p, false),
      el('div', { class: 'meta' },
        el('div', { class: 'name', text: p.name }),
        el('div', { class: 'bib', text: 'Bib #' + p.bib }),
        personChips(p))))));
  }

  /* ----- candidate card: confirm identity -> issue medal ----- */

  const MANUAL_REASONS = [
    'Checked photo ID against registration',
    'Bib number and race pack match the person',
    'Face scan not available or failed',
    'Other (describe below)',
  ];

  function renderCandidate(p, ctx) {
    const root = $('verifyResult');
    let reasonSelect = null;
    let noteInput = null;
    const errLine = el('p', { class: 'error hidden', role: 'alert' });

    const parts = [
      el('div', { class: 'result-head' }, avatar(p, true),
        el('div', null,
          el('div', { class: 'name', text: p.name }),
          el('div', { class: 'bib', text: '#' + p.bib }),
          personChips(p))),
    ];
    if (ctx.banner) parts.push(el('div', { class: 'notice', text: ctx.banner }));
    if (p.medalStatus === 'collected') {
      parts.push(el('div', { class: 'notice bad', text: 'Records show this participant ALREADY COLLECTED a medal on ' + fmtDateTime(p.collectedAt) + '.' }));
    }
    if (ctx.method === 'manual') {
      reasonSelect = el('select', { 'aria-label': 'Reason for manual verification' },
        el('option', { value: '', text: 'Choose how you verified…' }),
        MANUAL_REASONS.map((r) => el('option', { value: r, text: r })));
      noteInput = el('input', { type: 'text', maxlength: '120', placeholder: 'Optional note', 'aria-label': 'Optional note', autocomplete: 'off' });
      parts.push(el('label', { text: 'Manual verification' }), reasonSelect, noteInput);
    }
    parts.push(errLine);

    const confirmBtn = el('button', { class: 'btn primary big', type: 'button', text: 'Confirm identity' });
    const cancelBtn = el('button', { class: 'btn', type: 'button', text: 'This is not the person', onclick: () => root.replaceChildren() });
    confirmBtn.addEventListener('click', async () => {
      hideError(errLine);
      let note = ctx.note || '';
      if (ctx.method === 'manual') {
        if (!reasonSelect.value) {
          showError(errLine, 'Choose how you verified this person.');
          return;
        }
        const extra = noteInput.value.trim();
        note = reasonSelect.value + (extra ? ' — ' + extra : '') + (ctx.note ? ' [' + ctx.note + ']' : '');
      }
      confirmBtn.disabled = true;
      cancelBtn.disabled = true;
      try {
        await DB.verify(p.id, { method: ctx.method, distance: ctx.distance, note });
        await refreshData();
        await renderCollectStep(findParticipant(p.id) || p);
      } catch (err) {
        confirmBtn.disabled = false;
        cancelBtn.disabled = false;
        showError(errLine, 'Could not record verification: ' + err.message);
      }
    });
    parts.push(el('div', { class: 'stack' }, confirmBtn, cancelBtn));
    root.replaceChildren(el('div', { class: 'result-card' }, parts));
    root.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  function nextPersonButton() {
    return el('button', {
      class: 'btn', type: 'button', text: 'Next participant',
      onclick: () => {
        $('verifyResult').replaceChildren();
        if ($('manualSearch')) { $('manualSearch').value = ''; renderManualResults(); }
      },
    });
  }

  function duplicateAlert(p, attempts) {
    return el('div', { class: 'alert bad' },
      el('div', { class: 'alert-title', text: '⚠ DUPLICATE — DO NOT ISSUE' }),
      el('p', { text: '#' + p.bib + ' ' + p.name + ' already collected a medal on ' + fmtDateTime(p.collectedAt) + '.' }),
      el('p', { text: 'Duplicate attempts recorded for this participant: ' + attempts }),
      nextPersonButton());
  }

  async function renderCollectStep(p) {
    const root = $('verifyResult');
    if (p.medalStatus === 'collected') {
      let attempts = p.duplicateAttempts || 0;
      try {
        const res = await DB.registerDuplicate(p.id);
        attempts = res.participant.duplicateAttempts;
        await refreshData();
      } catch (err) {
        toast('Could not log the duplicate attempt: ' + err.message, 'bad');
      }
      root.replaceChildren(duplicateAlert(p, attempts));
      return;
    }
    const issueBtn = el('button', { class: 'btn good big', type: 'button', text: 'Issue medal now' });
    const errLine = el('p', { class: 'error hidden', role: 'alert' });
    issueBtn.addEventListener('click', async () => {
      issueBtn.disabled = true;
      hideError(errLine);
      try {
        const res = await DB.collect(p.id);
        await refreshData();
        const fresh = res.participant;
        if (res.result === 'collected') {
          root.replaceChildren(el('div', { class: 'alert good' },
            el('div', { class: 'alert-title', text: '✅ Medal issued' }),
            el('p', { text: '#' + fresh.bib + ' ' + fresh.name + ' — ' + fmtDateTime(fresh.collectedAt) }),
            nextPersonButton()));
        } else {
          root.replaceChildren(duplicateAlert(fresh, fresh.duplicateAttempts));
        }
      } catch (err) {
        issueBtn.disabled = false;
        showError(errLine, 'Could not record the medal: ' + err.message);
      }
    });
    root.replaceChildren(el('div', { class: 'result-card' },
      el('div', { class: 'result-head' }, avatar(p, true),
        el('div', null, el('div', { class: 'name', text: p.name }), el('div', { class: 'bib', text: '#' + p.bib }))),
      el('div', { class: 'notice good', text: 'Identity confirmed. Medal not collected yet.' }),
      errLine,
      el('div', { class: 'stack' }, issueBtn, nextPersonButton())));
  }

  /* =====================================================================
   *  People
   * ===================================================================== */

  function bindPeople() {
    $('peopleSearch').addEventListener('input', renderPeople);
    $('peopleFilter').addEventListener('change', renderPeople);
  }

  function renderPeople() {
    const q = $('peopleSearch').value.trim().toLowerCase();
    const f = $('peopleFilter').value;
    const filters = {
      all: () => true,
      pending: (p) => p.medalStatus !== 'collected',
      collected: (p) => p.medalStatus === 'collected',
      noface: (p) => !p.descriptors.length,
      notverified: (p) => !p.verified,
      duplicates: (p) => p.duplicateAttempts > 0,
    };
    const list = state.participants.filter((p) => (!q || p.name.toLowerCase().includes(q) || p.bib.toLowerCase().includes(q)) && filters[f](p));
    const MAX = 200;
    $('peopleCount').textContent = state.participants.length
      ? list.length + ' of ' + state.participants.length + ' shown' + (list.length > MAX ? ' (first ' + MAX + ')' : '')
      : 'No participants registered yet. Use the Register tab.';
    $('peopleList').replaceChildren(...list.slice(0, MAX).map((p) => el('li', null,
      el('button', { class: 'person', type: 'button', onclick: () => openPersonModal(p.id) },
        avatar(p, false),
        el('div', { class: 'meta' },
          el('div', { class: 'name', text: p.name }),
          el('div', { class: 'bib', text: 'Bib #' + p.bib }),
          personChips(p))))));
  }

  function openPersonModal(id) {
    const p = findParticipant(id);
    if (!p) return;
    const dl = el('dl', null,
      el('dt', { text: 'Bib' }), el('dd', { text: '#' + p.bib }),
      el('dt', { text: 'Registered' }), el('dd', { text: fmtDateTime(p.createdAt) }),
      el('dt', { text: 'Face' }), el('dd', { text: p.descriptors.length ? p.descriptors.length + ' samples, ' + fmtDateTime(p.faceRegisteredAt) : 'Not registered' }),
      el('dt', { text: 'Verified' }), el('dd', { text: p.verified ? 'Yes (' + p.verifyMethod + ') ' + fmtDateTime(p.verifiedAt) : 'No' }),
      p.verified && p.verifyNote ? el('dt', { text: 'Note' }) : null, p.verified && p.verifyNote ? el('dd', { text: p.verifyNote }) : null,
      el('dt', { text: 'Medal' }), el('dd', { text: p.medalStatus === 'collected' ? 'Collected ' + fmtDateTime(p.collectedAt) : 'Pending' }),
      el('dt', { text: 'Duplicates' }), el('dd', { text: p.duplicateAttempts ? p.duplicateAttempts + ' (last ' + fmtDateTime(p.lastDuplicateAt) + ')' : 'None' }));
    const body = el('div', null, el('div', { class: 'result-head' }, avatar(p, true), el('div', { class: 'name', text: p.name })), dl);

    const actions = [
      { label: 'Verify / issue medal', kind: 'primary', onClick: () => { showView('verify'); setVerifyMode('manual'); renderCandidate(p, { method: 'manual', distance: null, note: '', banner: '' }); } },
      { label: p.descriptors.length ? 'Re-register face' : 'Register face', onClick: () => startEnroll(p.id, 'people') },
    ];
    if (p.medalStatus === 'collected') {
      actions.push({
        label: 'Reset medal to pending',
        onClick: async () => {
          const go = await confirmDialog({ title: 'Reset medal status?', message: 'Use this only to correct a mistake. #' + p.bib + ' ' + p.name + ' will be marked as NOT collected. This is written to the activity log.', confirmText: 'Reset', danger: true });
          if (!go) return;
          await DB.resetMedal(p.id);
          await refreshData();
          renderPeople();
          toast('Medal status reset for #' + p.bib, 'good');
        },
      });
    }
    actions.push({
      label: 'Delete participant',
      kind: 'danger',
      onClick: async () => {
        const go = await confirmDialog({ title: 'Delete participant?', message: '#' + p.bib + ' ' + p.name + ' and their face data will be permanently removed from this device.', confirmText: 'Delete', danger: true });
        if (!go) return;
        await DB.deleteParticipant(p.id);
        await refreshData();
        renderPeople();
        toast('Deleted #' + p.bib, 'good');
      },
    });
    actions.push({ label: 'Close' });
    openModal({ title: 'Participant', body, actions });
  }

  /* =====================================================================
   *  Settings, export, import
   * ===================================================================== */

  function bindSettings() {
    $('thresholdRange').addEventListener('input', () => {
      state.settings.threshold = parseFloat($('thresholdRange').value);
      $('thresholdValue').textContent = state.settings.threshold.toFixed(2);
    });
    $('thresholdRange').addEventListener('change', saveSettings);
    $('storeThumbs').addEventListener('change', () => {
      state.settings.storeThumbs = $('storeThumbs').checked;
      saveSettings();
    });
    $('btnPrepare').addEventListener('click', async () => {
      if (!navigator.onLine) {
        toast('You are offline. Connect to the internet to download or refresh the files.', 'warn');
        return;
      }
      setDisabled(['btnPrepare'], true);
      await initFace(true);
      setDisabled(['btnPrepare'], false);
    });
    $('btnExportCsv').addEventListener('click', exportParticipantsCsv);
    $('btnExportLog').addEventListener('click', exportLogCsv);
    $('btnExportJson').addEventListener('click', exportJson);
    $('importFile').addEventListener('change', importBackup);
    $('btnClear').addEventListener('click', clearEverything);
    $('aboutVersion').textContent = 'Face library: @vladmandic/face-api ' + Face.VERSION + ' (face-api.js, MIT licence). Prototype version 1.0.';
  }

  async function renderSettings() {
    $('thresholdRange').value = String(state.settings.threshold);
    $('thresholdValue').textContent = state.settings.threshold.toFixed(2);
    $('storeThumbs').checked = !!state.settings.storeThumbs;
    const src = Face.getSources();
    $('offlineStatus').textContent =
      (state.offline.prepared ? 'The face library and model are saved on this phone' : 'The face library and model are NOT saved on this phone yet') +
      (src ? ' (source: ' + (src.kind === 'local' ? 'files bundled with the app' : 'one-time download') + ').' : '.') +
      (state.offline.swActive ? ' The app itself can open without internet.' : ' Offline opening of the app is not active yet — reload once while online.') +
      (state.offline.swError ? ' (' + state.offline.swError + ')' : '');
    let text = '';
    try {
      if (navigator.storage && navigator.storage.estimate) {
        const est = await navigator.storage.estimate();
        text += 'Using about ' + ((est.usage || 0) / 1048576).toFixed(1) + ' MB. ';
      }
      if (navigator.storage && navigator.storage.persisted) {
        state.persisted = await navigator.storage.persisted();
        text += state.persisted
          ? 'Storage is marked persistent.'
          : 'Storage is not marked persistent: iOS may clear data if the app is unused for a long time. Export a backup regularly.';
      }
    } catch (e) { /* ignore */ }
    $('storageStatus').textContent = text || 'Storage information is not available in this browser.';
  }

  function showExportReady(file) {
    state.pendingExport = file;
    const box = $('exportReady');
    const buttons = [];
    if (canShareFile(file)) {
      buttons.push(el('button', {
        class: 'btn primary', type: 'button', text: 'Share / Save to Files',
        onclick: async () => {
          try { await shareFile(file); } catch (err) { toast('Sharing failed: ' + err.message + '. Try Download.', 'bad'); }
        },
      }));
    }
    buttons.push(el('button', {
      class: 'btn', type: 'button', text: 'Download',
      onclick: () => { try { downloadFile(file); } catch (err) { toast('Download failed: ' + err.message, 'bad'); } },
    }));
    box.replaceChildren(
      el('div', { class: 'fname', text: 'Ready: ' + file.name + ' (' + Math.max(1, Math.round(file.size / 1024)) + ' KB)' }),
      el('div', { class: 'stack' }, buttons));
    box.classList.remove('hidden');
  }

  async function exportParticipantsCsv() {
    try {
      await refreshData();
      const rows = [['bib', 'name', 'consent_recorded', 'registered_at', 'face_registered', 'face_samples', 'face_registered_at',
        'identity_verified', 'verification_method', 'verified_at', 'verification_note', 'medal_status', 'medal_collected_at',
        'duplicate_attempts', 'last_duplicate_attempt_at']];
      for (const p of state.participants) {
        rows.push([p.bib, p.name, p.consent ? 'yes' : 'no', fmtStamp(p.createdAt), p.descriptors.length ? 'yes' : 'no', p.descriptors.length,
          fmtStamp(p.faceRegisteredAt), p.verified ? 'yes' : 'no', p.verifyMethod || '', fmtStamp(p.verifiedAt), p.verifyNote || '',
          p.medalStatus, fmtStamp(p.collectedAt), p.duplicateAttempts || 0, fmtStamp(p.lastDuplicateAt)]);
      }
      showExportReady(makeFile(toCsv(rows), 'score-marathon-participants-' + fileStamp() + '.csv', 'text/csv'));
    } catch (err) {
      toast('Export failed: ' + err.message, 'bad');
    }
  }

  async function exportLogCsv() {
    try {
      const events = await DB.getAllEvents();
      const rows = [['time', 'type', 'bib', 'name', 'message']];
      for (const e of events) rows.push([fmtStamp(e.ts), e.type, e.bib || '', e.name || '', e.message || '']);
      showExportReady(makeFile(toCsv(rows), 'score-marathon-activity-' + fileStamp() + '.csv', 'text/csv'));
    } catch (err) {
      toast('Export failed: ' + err.message, 'bad');
    }
  }

  async function exportJson() {
    try {
      const payload = {
        app: 'SCORE-MFV',
        formatVersion: 1,
        exportedAt: new Date().toISOString(),
        note: 'Contains face data (biometric). Keep private.',
        participants: await DB.getAllParticipants(),
        events: await DB.getAllEvents(),
      };
      showExportReady(makeFile(JSON.stringify(payload), 'score-marathon-backup-' + fileStamp() + '.json', 'application/json'));
    } catch (err) {
      toast('Backup failed: ' + err.message, 'bad');
    }
  }

  function chooseImportMode(count) {
    return new Promise((resolve) => {
      openModal({
        title: 'Restore backup',
        body: el('div', null,
          el('p', { text: 'The file contains ' + count + ' participant(s).' }),
          el('p', { text: 'Merge keeps what is on this phone and adds only people not already here (same bib or id are skipped). Replace deletes everything on this phone first.' })),
        actions: [
          { label: 'Merge', kind: 'primary', onClick: () => { resolve('merge'); } },
          { label: 'Replace everything', kind: 'danger', onClick: () => { resolve('replace'); } },
          { label: 'Cancel', onClick: () => { resolve(null); } },
        ],
      });
    });
  }

  async function importBackup(ev) {
    const input = ev.currentTarget;
    const file = input.files && input.files[0];
    input.value = '';
    if (!file) return;
    try {
      if (file.size > 60 * 1024 * 1024) throw new Error('That file is too large to be a backup of this app.');
      let data;
      try {
        data = JSON.parse(await file.text());
      } catch (e) {
        throw new Error('That file is not a valid backup (it could not be read as JSON).');
      }
      if (!data || data.app !== 'SCORE-MFV' || !Array.isArray(data.participants)) {
        throw new Error('That file is not a backup made by this app.');
      }
      const mode = await chooseImportMode(data.participants.length);
      if (!mode) return;
      if (mode === 'replace') {
        const go = await confirmDialog({ title: 'Replace everything?', message: 'All current participants and activity on this phone will be deleted and replaced by the backup.', confirmText: 'Replace', danger: true, typedWord: 'REPLACE' });
        if (!go) return;
      }
      const res = await DB.importData(data, mode);
      await refreshData();
      renderAll();
      toast('Restored: ' + res.added + ' added, ' + res.skipped + ' skipped.', 'good');
    } catch (err) {
      toast('Restore failed: ' + err.message, 'bad', 7000);
    }
  }

  async function clearEverything() {
    const go = await confirmDialog({
      title: 'Delete everything?',
      message: 'This permanently deletes ALL participants, face data and activity from this phone. Export a backup first if you may need it.',
      confirmText: 'Delete everything', danger: true, typedWord: 'DELETE',
    });
    if (!go) return;
    try {
      await DB.clearAll();
      await refreshData();
      renderAll();
      toast('All participant data deleted.', 'good');
    } catch (err) {
      toast('Could not delete: ' + err.message, 'bad');
    }
  }

  /* =====================================================================
   *  Start-up
   * ===================================================================== */

  function renderAll() {
    renderDashboard();
    renderPeople();
    renderSettings();
    renderStatus();
  }

  async function boot() {
    bindNavigation();
    bindRegister();
    bindEnroll();
    bindVerify();
    bindPeople();
    bindSettings();
    window.addEventListener('online', renderStatus);
    window.addEventListener('offline', renderStatus);
    document.addEventListener('visibilitychange', () => { if (document.hidden) stopAllCameras(); });
    window.addEventListener('pagehide', stopAllCameras);

    try {
      await DB.open();
      state.dbOk = true;
      const saved = await DB.getMeta('settings');
      if (saved && typeof saved === 'object') {
        const t = Number(saved.threshold);
        state.settings = {
          threshold: isFinite(t) ? Math.min(0.65, Math.max(0.35, t)) : DEFAULT_SETTINGS.threshold,
          storeThumbs: saved.storeThumbs !== false,
        };
      }
      await refreshData();
    } catch (err) {
      state.dbOk = false;
      state.model.message = err.message;
      renderStatus();
      return;
    }

    renderAll();
    updateVerifyUI();
    renderManualResults();

    try {
      if (navigator.storage && navigator.storage.persist) await navigator.storage.persist();
    } catch (e) { /* not important */ }

    await registerServiceWorker();
    renderStatus();
    initFace(false);
  }

  boot();
})();
