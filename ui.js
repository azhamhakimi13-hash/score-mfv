'use strict';
/*
 * ui.js — small helpers: building page elements safely, toasts, pop-up
 * dialogs, date formatting and CSV/file export helpers.
 *
 * Names typed by users are always inserted as plain text (never as HTML),
 * so a strange name can never break or hijack the page.
 */
const UI = (() => {
  /** el('div', {class:'x', text:'hi', onclick: fn}, child1, child2) */
  function el(tag, attrs, ...children) {
    const node = document.createElement(tag);
    if (attrs) {
      for (const [k, v] of Object.entries(attrs)) {
        if (v === undefined || v === null || v === false) continue;
        if (k === 'class') node.className = v;
        else if (k === 'text') node.textContent = v;
        else if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2).toLowerCase(), v);
        else node.setAttribute(k, v === true ? '' : String(v));
      }
    }
    for (const c of children.flat()) {
      if (c === null || c === undefined || c === false) continue;
      node.append(c.nodeType ? c : document.createTextNode(String(c)));
    }
    return node;
  }

  /* ---------- toasts ---------- */

  function toast(message, kind, ms) {
    const box = document.getElementById('toasts');
    if (!box) return;
    const t = el('div', { class: 'toast ' + (kind || 'info'), role: 'status', text: message });
    box.append(t);
    setTimeout(() => t.remove(), ms || 4000);
  }

  /* ---------- modal dialogs ---------- */

  function closeModal() {
    const old = document.getElementById('modalRoot');
    if (old) old.remove();
    document.body.classList.remove('modal-open');
  }

  /**
   * openModal({ title, body: Node, actions: [{label, kind, onClick}] })
   * An action's onClick may return false to keep the dialog open.
   */
  function openModal({ title, body, actions }) {
    closeModal();
    const buttons = (actions || []).map((a) => el('button', {
      class: 'btn ' + (a.kind || ''),
      type: 'button',
      text: a.label,
      onclick: async (ev) => {
        const btn = ev.currentTarget;
        btn.disabled = true;
        try {
          const keep = a.onClick ? await a.onClick() : undefined;
          if (keep === false) {
            btn.disabled = false;
            return;
          }
        } catch (err) {
          btn.disabled = false;
          toast(err && err.message ? err.message : 'Something went wrong.', 'bad');
          return;
        }
        closeModal();
      },
    }));
    const overlay = el('div', { class: 'modal-overlay', id: 'modalRoot', role: 'dialog', 'aria-modal': 'true', 'aria-label': title },
      el('div', { class: 'modal' },
        el('h3', { text: title }),
        el('div', { class: 'modal-body' }, body),
        el('div', { class: 'modal-actions' }, buttons)));
    document.body.append(overlay);
    document.body.classList.add('modal-open');
  }

  /** Returns a Promise<boolean>. typedWord (optional) forces the user to type a word to confirm. */
  function confirmDialog({ title, message, confirmText, cancelText, danger, typedWord }) {
    return new Promise((resolve) => {
      let input = null;
      let errorLine = null;
      const body = el('div', null,
        ...String(message).split('\n').map((line) => el('p', { text: line })));
      if (typedWord) {
        input = el('input', { type: 'text', autocapitalize: 'characters', autocomplete: 'off', 'aria-label': 'Type ' + typedWord + ' to confirm', placeholder: 'Type ' + typedWord });
        errorLine = el('p', { class: 'error hidden', text: 'Type ' + typedWord + ' exactly to continue.' });
        body.append(input, errorLine);
      }
      openModal({
        title,
        body,
        actions: [
          { label: cancelText || 'Cancel', onClick: () => { resolve(false); } },
          {
            label: confirmText || 'Confirm',
            kind: danger ? 'danger' : 'primary',
            onClick: () => {
              if (typedWord && input.value.trim().toUpperCase() !== typedWord) {
                errorLine.classList.remove('hidden');
                return false;
              }
              resolve(true);
            },
          },
        ],
      });
    });
  }

  /* ---------- formatting ---------- */

  const pad = (n) => String(n).padStart(2, '0');

  function fmtDateTime(ts) {
    if (!ts) return '—';
    return new Date(ts).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', second: '2-digit' });
  }

  /** 2026-12-18 14:05:09 (local time) — for spreadsheets and file names */
  function fmtStamp(ts) {
    if (!ts) return '';
    const d = new Date(ts);
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + ' ' +
      pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds());
  }

  function fileStamp() {
    const d = new Date();
    return d.getFullYear() + pad(d.getMonth() + 1) + pad(d.getDate()) + '-' + pad(d.getHours()) + pad(d.getMinutes());
  }

  function initials(name) {
    const parts = String(name).trim().split(/\s+/).filter(Boolean);
    if (!parts.length) return '?';
    const first = parts[0][0];
    const last = parts.length > 1 ? parts[parts.length - 1][0] : '';
    return (first + last).toUpperCase();
  }

  /* ---------- CSV ---------- */

  function csvCell(value) {
    let s = value === null || value === undefined ? '' : String(value);
    // Stop spreadsheet programs from running text that starts with = + - @ as a formula.
    if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
    if (/[",\r\n]/.test(s)) s = '"' + s.replace(/"/g, '""') + '"';
    return s;
  }

  /** rows = array of arrays. Adds a BOM so Excel reads accents correctly. */
  function toCsv(rows) {
    return '\uFEFF' + rows.map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n';
  }

  /* ---------- saving / sharing files ---------- */

  function makeFile(text, filename, mime) {
    return new File([text], filename, { type: mime });
  }

  function canShareFile(file) {
    try {
      return !!(navigator.share && navigator.canShare && navigator.canShare({ files: [file] }));
    } catch (e) {
      return false;
    }
  }

  async function shareFile(file) {
    try {
      await navigator.share({ files: [file], title: file.name });
    } catch (err) {
      if (err && err.name === 'AbortError') return; // user closed the share sheet
      throw err;
    }
  }

  function downloadFile(file) {
    const url = URL.createObjectURL(file);
    const a = el('a', { href: url, download: file.name });
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  }

  return {
    el, toast, openModal, closeModal, confirmDialog,
    fmtDateTime, fmtStamp, fileStamp, initials, toCsv,
    makeFile, canShareFile, shareFile, downloadFile,
  };
})();
