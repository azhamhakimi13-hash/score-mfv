'use strict';
/*
 * db.js — local database (IndexedDB) for SCORE MARATHON FACE VERIFICATION
 *
 * Everything is stored on THIS device only. Nothing is sent anywhere.
 *
 * Stores:
 *   participants : one record per runner (name, bib, face descriptors, status)
 *   events       : activity log (registered, verified, collected, duplicates...)
 *   meta         : small key/value settings
 */
const DB = (() => {
  const DB_NAME = 'score-marathon-fv';
  const DB_VERSION = 1;
  let dbPromise = null;

  /* ---------- opening the database ---------- */

  function open() {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise((resolve, reject) => {
      if (!('indexedDB' in window) || !window.indexedDB) {
        reject(new Error('This browser does not support IndexedDB (local storage). Use Safari on iPhone and turn off Private Browsing.'));
        return;
      }
      let req;
      try {
        req = indexedDB.open(DB_NAME, DB_VERSION);
      } catch (err) {
        reject(new Error('Local storage is blocked. If you are in Private Browsing, switch to a normal tab. (' + err.message + ')'));
        return;
      }
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains('participants')) {
          const s = db.createObjectStore('participants', { keyPath: 'id' });
          s.createIndex('bib', 'bib', { unique: true });
        }
        if (!db.objectStoreNames.contains('events')) {
          const e = db.createObjectStore('events', { keyPath: 'id', autoIncrement: true });
          e.createIndex('ts', 'ts');
        }
        if (!db.objectStoreNames.contains('meta')) {
          db.createObjectStore('meta', { keyPath: 'key' });
        }
      };
      req.onsuccess = () => {
        const db = req.result;
        db.onversionchange = () => { db.close(); dbPromise = null; };
        resolve(db);
      };
      req.onerror = () => {
        dbPromise = null;
        reject(req.error || new Error('Could not open the local database.'));
      };
      req.onblocked = () => {
        dbPromise = null;
        reject(new Error('The database is blocked by another open copy of this app. Close other tabs and reload.'));
      };
    });
    return dbPromise;
  }

  /* ---------- helpers ---------- */

  function newId() {
    if (window.crypto && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
    return 'p-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
  }

  async function readAll(storeName) {
    const db = await open();
    return new Promise((resolve, reject) => {
      const t = db.transaction(storeName, 'readonly');
      const r = t.objectStore(storeName).getAll();
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
  }

  function normalizeBib(raw) {
    return String(raw || '').replace(/\s+/g, '').toUpperCase();
  }

  function normalizeName(raw) {
    return String(raw || '').replace(/\s+/g, ' ').trim();
  }

  /** Returns an error message string, or '' if everything is fine. */
  function validateRegistration({ name, bib, consent }) {
    if (name.length < 2 || name.length > 80) return 'Enter the participant\'s full name (2 to 80 characters).';
    if (!/^[A-Z0-9][A-Z0-9-]{0,11}$/.test(bib)) return 'Bib number may only contain letters, numbers and hyphens (maximum 12 characters).';
    if (!consent) return 'Tick the box to confirm the participant agreed to their face data being stored on this device.';
    return '';
  }

  /* ---------- participants ---------- */

  async function getAllParticipants() {
    const list = await readAll('participants');
    list.sort((a, b) => a.bib.localeCompare(b.bib, undefined, { numeric: true }));
    return list;
  }

  async function addParticipant({ name, bib, consent }) {
    const db = await open();
    const record = {
      id: newId(),
      name,
      bib,
      consent: !!consent,
      createdAt: Date.now(),
      descriptors: [],
      thumb: null,
      faceRegisteredAt: null,
      verified: false,
      verifiedAt: null,
      verifyMethod: null,
      verifyNote: '',
      verifyDistance: null,
      medalStatus: 'pending',
      collectedAt: null,
      duplicateAttempts: 0,
      lastDuplicateAt: null,
    };
    return new Promise((resolve, reject) => {
      const t = db.transaction(['participants', 'events'], 'readwrite');
      const addReq = t.objectStore('participants').add(record);
      addReq.onerror = () => {
        const err = addReq.error;
        if (err && err.name === 'ConstraintError') {
          reject(new Error('Bib number ' + bib + ' is already registered.'));
        } else {
          reject(err || new Error('Could not save the participant.'));
        }
      };
      t.objectStore('events').add({
        ts: Date.now(), type: 'registered', participantId: record.id, bib, name,
        message: 'Registered — #' + bib + ' ' + name,
      });
      t.oncomplete = () => resolve(record);
      t.onabort = () => reject(t.error || new Error('Could not save the participant.'));
    });
  }

  /**
   * Read one participant, change it, write it back and (optionally) log
   * events — all inside ONE transaction so nothing can be half-saved.
   * mutator(participant, log) may return a value; it is passed back as `result`.
   */
  async function mutate(id, mutator) {
    const db = await open();
    return new Promise((resolve, reject) => {
      const t = db.transaction(['participants', 'events'], 'readwrite');
      const ps = t.objectStore('participants');
      const es = t.objectStore('events');
      let outcome = null;
      const g = ps.get(id);
      g.onsuccess = () => {
        const p = g.result;
        if (!p) {
          reject(new Error('Participant not found. They may have been deleted.'));
          t.abort();
          return;
        }
        try {
          const log = (ev) => es.add(Object.assign({ ts: Date.now(), participantId: p.id, bib: p.bib, name: p.name }, ev));
          const result = mutator(p, log);
          ps.put(p);
          outcome = { participant: p, result };
        } catch (err) {
          reject(err);
          t.abort();
        }
      };
      g.onerror = () => reject(g.error);
      t.oncomplete = () => resolve(outcome);
      t.onabort = () => reject(t.error || new Error('The database operation was cancelled.'));
    });
  }

  function saveFace(id, descriptors, thumb) {
    return mutate(id, (p, log) => {
      p.descriptors = descriptors;
      p.thumb = thumb || null;
      p.faceRegisteredAt = Date.now();
      log({ type: 'face_enrolled', message: 'Face registered — #' + p.bib + ' ' + p.name });
    });
  }

  function verify(id, { method, distance, note }) {
    return mutate(id, (p, log) => {
      const firstTime = !p.verified;
      if (firstTime) {
        p.verified = true;
        p.verifiedAt = Date.now();
        p.verifyMethod = method;
        p.verifyDistance = typeof distance === 'number' ? distance : null;
        p.verifyNote = note || '';
      }
      log({
        type: 'verified',
        message: 'Identity confirmed (' + method + ') — #' + p.bib + ' ' + p.name,
        method,
      });
      return { firstTime };
    });
  }

  /** Issue the medal. If it was already collected this is a duplicate attempt. */
  function collect(id) {
    return mutate(id, (p, log) => {
      if (p.medalStatus === 'collected') {
        p.duplicateAttempts = (p.duplicateAttempts || 0) + 1;
        p.lastDuplicateAt = Date.now();
        log({ type: 'duplicate_attempt', message: 'DUPLICATE medal attempt — #' + p.bib + ' ' + p.name });
        return 'duplicate';
      }
      p.medalStatus = 'collected';
      p.collectedAt = Date.now();
      log({ type: 'collected', message: 'Medal issued — #' + p.bib + ' ' + p.name });
      return 'collected';
    });
  }

  /** Record that someone tried to collect again (used when status is already collected). */
  function registerDuplicate(id) {
    return mutate(id, (p, log) => {
      p.duplicateAttempts = (p.duplicateAttempts || 0) + 1;
      p.lastDuplicateAt = Date.now();
      log({ type: 'duplicate_attempt', message: 'DUPLICATE medal attempt — #' + p.bib + ' ' + p.name });
    });
  }

  function resetMedal(id) {
    return mutate(id, (p, log) => {
      p.medalStatus = 'pending';
      p.collectedAt = null;
      log({ type: 'medal_reset', message: 'Medal status reset to pending — #' + p.bib + ' ' + p.name });
    });
  }

  async function deleteParticipant(id) {
    const db = await open();
    return new Promise((resolve, reject) => {
      const t = db.transaction(['participants', 'events'], 'readwrite');
      const ps = t.objectStore('participants');
      const g = ps.get(id);
      g.onsuccess = () => {
        const p = g.result;
        if (!p) return;
        ps.delete(id);
        t.objectStore('events').add({
          ts: Date.now(), type: 'deleted', participantId: id, bib: p.bib, name: p.name,
          message: 'Participant deleted — #' + p.bib + ' ' + p.name,
        });
      };
      t.oncomplete = () => resolve();
      t.onerror = () => reject(t.error);
      t.onabort = () => reject(t.error || new Error('Could not delete the participant.'));
    });
  }

  /* ---------- events (activity log) ---------- */

  async function logEvent(ev) {
    const db = await open();
    return new Promise((resolve, reject) => {
      const t = db.transaction('events', 'readwrite');
      t.objectStore('events').add(Object.assign({ ts: Date.now() }, ev));
      t.oncomplete = () => resolve();
      t.onerror = () => reject(t.error);
      t.onabort = () => reject(t.error || new Error('Could not write the activity log.'));
    });
  }

  async function getRecentEvents(limit) {
    const db = await open();
    return new Promise((resolve, reject) => {
      const out = [];
      const t = db.transaction('events', 'readonly');
      const c = t.objectStore('events').openCursor(null, 'prev');
      c.onsuccess = () => {
        const cur = c.result;
        if (cur && out.length < limit) {
          out.push(cur.value);
          cur.continue();
        } else {
          resolve(out);
        }
      };
      c.onerror = () => reject(c.error);
    });
  }

  function getAllEvents() {
    return readAll('events');
  }

  /* ---------- meta (settings) ---------- */

  async function getMeta(key) {
    const db = await open();
    return new Promise((resolve, reject) => {
      const r = db.transaction('meta', 'readonly').objectStore('meta').get(key);
      r.onsuccess = () => resolve(r.result ? r.result.value : undefined);
      r.onerror = () => reject(r.error);
    });
  }

  async function setMeta(key, value) {
    const db = await open();
    return new Promise((resolve, reject) => {
      const t = db.transaction('meta', 'readwrite');
      t.objectStore('meta').put({ key, value });
      t.oncomplete = () => resolve();
      t.onerror = () => reject(t.error);
      t.onabort = () => reject(t.error || new Error('Could not save the setting.'));
    });
  }

  /* ---------- wipe / import ---------- */

  async function clearAll() {
    const db = await open();
    return new Promise((resolve, reject) => {
      const t = db.transaction(['participants', 'events'], 'readwrite');
      t.objectStore('participants').clear();
      t.objectStore('events').clear();
      t.oncomplete = () => resolve();
      t.onerror = () => reject(t.error);
      t.onabort = () => reject(t.error || new Error('Could not clear the data.'));
    });
  }

  /** Validate and clean one participant read from a backup file. Throws on bad data. */
  function sanitizeParticipant(raw) {
    if (!raw || typeof raw !== 'object') throw new Error('The backup file contains an invalid participant entry.');
    const str = (v, max) => (typeof v === 'string' ? v.slice(0, max) : '');
    const num = (v) => (typeof v === 'number' && isFinite(v) ? v : null);
    const id = str(raw.id, 100);
    const name = normalizeName(str(raw.name, 80));
    const bib = normalizeBib(str(raw.bib, 12));
    if (!id || !name || !/^[A-Z0-9][A-Z0-9-]{0,11}$/.test(bib)) {
      throw new Error('The backup file has a participant with a missing or invalid id, name or bib number.');
    }
    const descriptors = Array.isArray(raw.descriptors)
      ? raw.descriptors.filter((d) => Array.isArray(d) && d.length === 128 && d.every((n) => typeof n === 'number' && isFinite(n)))
      : [];
    const thumbOk = typeof raw.thumb === 'string' && raw.thumb.startsWith('data:image/jpeg;base64,') && raw.thumb.length < 100000;
    return {
      id, name, bib,
      consent: !!raw.consent,
      createdAt: num(raw.createdAt) || Date.now(),
      descriptors,
      thumb: thumbOk ? raw.thumb : null,
      faceRegisteredAt: descriptors.length ? num(raw.faceRegisteredAt) : null,
      verified: !!raw.verified,
      verifiedAt: num(raw.verifiedAt),
      verifyMethod: raw.verifyMethod === 'face' || raw.verifyMethod === 'manual' ? raw.verifyMethod : null,
      verifyNote: str(raw.verifyNote, 300),
      verifyDistance: num(raw.verifyDistance),
      medalStatus: raw.medalStatus === 'collected' ? 'collected' : 'pending',
      collectedAt: num(raw.collectedAt),
      duplicateAttempts: Math.max(0, Math.floor(num(raw.duplicateAttempts) || 0)),
      lastDuplicateAt: num(raw.lastDuplicateAt),
    };
  }

  function sanitizeEvent(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const str = (v, max) => (typeof v === 'string' ? v.slice(0, max) : '');
    const ts = typeof raw.ts === 'number' && isFinite(raw.ts) ? raw.ts : Date.now();
    return {
      ts,
      type: str(raw.type, 40) || 'note',
      participantId: str(raw.participantId, 100),
      bib: str(raw.bib, 12),
      name: str(raw.name, 80),
      message: str(raw.message, 300),
    };
  }

  /**
   * Import a parsed backup. mode = 'merge' (keep existing, skip clashes) or 'replace'.
   * Returns { added, skipped }.
   */
  async function importData(data, mode) {
    if (!data || !Array.isArray(data.participants)) throw new Error('This is not a valid backup file.');
    const cleaned = data.participants.map(sanitizeParticipant);

    const seenIds = new Set();
    const seenBibs = new Set();
    for (const p of cleaned) {
      if (seenIds.has(p.id) || seenBibs.has(p.bib)) {
        throw new Error('The backup file lists bib number ' + p.bib + ' (or the same participant) more than once.');
      }
      seenIds.add(p.id);
      seenBibs.add(p.bib);
    }

    const existing = mode === 'merge' ? await readAll('participants') : [];
    const existingIds = new Set(existing.map((p) => p.id));
    const existingBibs = new Set(existing.map((p) => p.bib));
    const toAdd = [];
    let skipped = 0;
    for (const p of cleaned) {
      if (mode === 'merge' && (existingIds.has(p.id) || existingBibs.has(p.bib))) {
        skipped++;
      } else {
        toAdd.push(p);
      }
    }
    const addIds = new Set(toAdd.map((p) => p.id));
    const events = (Array.isArray(data.events) ? data.events : [])
      .map(sanitizeEvent)
      .filter((e) => e && (mode === 'replace' || addIds.has(e.participantId)));

    const db = await open();
    return new Promise((resolve, reject) => {
      const t = db.transaction(['participants', 'events'], 'readwrite');
      const ps = t.objectStore('participants');
      const es = t.objectStore('events');
      if (mode === 'replace') {
        ps.clear();
        es.clear();
      }
      toAdd.forEach((p) => ps.put(p));
      events.forEach((e) => es.add(e));
      es.add({
        ts: Date.now(), type: 'import', participantId: '', bib: '', name: '',
        message: 'Backup imported (' + mode + '): ' + toAdd.length + ' added, ' + skipped + ' skipped',
      });
      t.oncomplete = () => resolve({ added: toAdd.length, skipped });
      t.onerror = () => reject(t.error);
      t.onabort = () => reject(t.error || new Error('The import was cancelled and nothing was changed.'));
    });
  }

  return {
    open, getAllParticipants, addParticipant, saveFace, verify, collect, registerDuplicate,
    resetMedal, deleteParticipant, logEvent, getRecentEvents, getAllEvents, getMeta, setMeta,
    clearAll, importData, normalizeBib, normalizeName, validateRegistration,
  };
})();
