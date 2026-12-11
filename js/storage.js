/* Persistence: settings in localStorage; sessions + samples in IndexedDB. Sample writes are batched. */
(function (root) {
  'use strict';
  var LS = 'sh.settings.v1';
  var DEFAULTS = { helperUrl: 'http://127.0.0.1:8765', pollMs: 2500, opacity: 0.65, radiusM: 15, gridRadius: 2.5, power: 2, agg: 'avg', deadZone: true,
    minAcc: 25, binM: 3, showHeat: true, showDbm: true, showDots: true, showLocator: false, labelSize: 13, useBle: true, useWifi: true };
  function loadSettings() { try { return Object.assign({}, DEFAULTS, JSON.parse(localStorage.getItem(LS) || '{}')); } catch (e) { return Object.assign({}, DEFAULTS); } }
  function saveSettings(s) { localStorage.setItem(LS, JSON.stringify(s)); }

  var DB = 'signal-heatmap', db = null;
  function open() {
    if (db) return Promise.resolve(db);
    return new Promise(function (res, rej) {
      var rq = indexedDB.open(DB, 1);
      rq.onupgradeneeded = function () {
        var d = rq.result;
        if (!d.objectStoreNames.contains('sessions')) d.createObjectStore('sessions', { keyPath: 'id' });
        if (!d.objectStoreNames.contains('samples')) d.createObjectStore('samples', { keyPath: 'k', autoIncrement: true }).createIndex('sid', 'sid');
      };
      rq.onsuccess = function () { db = rq.result; res(db); };
      rq.onerror = function () { rej(rq.error); };
    });
  }
  function tx(stores, mode, fn) {
    return open().then(function (d) {
      return new Promise(function (res, rej) {
        var t = d.transaction(stores, mode), out; out = fn(t);
        t.oncomplete = function () { res(out && out.result !== undefined ? out.result : out); };
        t.onerror = function () { rej(t.error); }; t.onabort = function () { rej(t.error); };
      });
    });
  }
  function getAll(store, index, key) {
    return open().then(function (d) {
      return new Promise(function (res, rej) {
        var s = d.transaction(store).objectStore(store), rq = index ? s.index(index).getAll(key) : s.getAll();
        rq.onsuccess = function () { res(rq.result); }; rq.onerror = function () { rej(rq.error); };
      });
    });
  }
  function newId() { return 's' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6); }
  function saveSession(s) { s.updated = Date.now(); return tx(['sessions'], 'readwrite', function (t) { t.objectStore('sessions').put(s); }).then(function () { return s; }); }
  function listSessions() { return getAll('sessions').then(function (l) { return l.sort(function (a, b) { return b.created - a.created; }); }); }
  function getSamples(sid) { return getAll('samples', 'sid', sid).then(function (l) { return l.sort(function (a, b) { return a.t - b.t; }); }); }
  function deleteSession(sid) {
    return getAll('samples', 'sid', sid).then(function (l) {
      return tx(['sessions', 'samples'], 'readwrite', function (t) {
        t.objectStore('sessions').delete(sid);
        var st = t.objectStore('samples'); l.forEach(function (x) { st.delete(x.k); });
      });
    });
  }
  function deleteSamples(keys) { return tx(['samples'], 'readwrite', function (t) { var st = t.objectStore('samples'); keys.forEach(function (k) { st.delete(k); }); }); }

  // Batched sample writer: queue -> one transaction every `ms` or when `max` queued.
  var queue = [], timer = null, BATCH_MS = 3000, BATCH_MAX = 25, flushing = Promise.resolve();
  function addSample(s) {
    queue.push(s);
    if (queue.length >= BATCH_MAX) return flush();
    if (!timer) timer = setTimeout(flush, BATCH_MS);
    return Promise.resolve();
  }
  function flush() {
    clearTimeout(timer); timer = null;
    if (!queue.length) return flushing;
    var batch = queue; queue = [];
    flushing = flushing.then(function () {
      return tx(['samples'], 'readwrite', function (t) { var st = t.objectStore('samples'); batch.forEach(function (s) { var rq = st.add(s); rq.onsuccess = function () { s.k = rq.result; }; }); });
    }).catch(function (e) { console.warn('sample flush failed', e); });
    return flushing;
  }
  function pending() { return queue.length; }

  root.SHStore = { DEFAULTS: DEFAULTS, loadSettings: loadSettings, saveSettings: saveSettings, newId: newId, saveSession: saveSession, listSessions: listSessions,
    getSamples: getSamples, deleteSession: deleteSession, deleteSamples: deleteSamples, addSample: addSample, flush: flush, pending: pending };
})(typeof self !== 'undefined' ? self : this);
