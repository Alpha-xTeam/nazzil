/* نزّل — واجهة التطبيق (بدون أي مكتبات خارجية) */
(function () {
  'use strict';

  var $ = function (sel, root) { return (root || document).querySelector(sel); };
  var $$ = function (sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); };
  var sleep = function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };

  var HISTORY_KEY = 'nazzil.history.v1';
  var DIR_KEY = 'nazzil.dir.v1';

  /* ============ الاتصال بـ Tauri (أو وضع المعاينة بالمتصفح) ============ */
  var native = !!(window.__TAURI__ && window.__TAURI__.core && window.__TAURI__.core.invoke);
  var tauriWin = native && window.__TAURI__.window && window.__TAURI__.window.getCurrentWindow
    ? window.__TAURI__.window.getCurrentWindow()
    : null;

  var DEMO_THUMB = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" width="640" height="360" viewBox="0 0 640 360">' +
    '<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#2a1c14"/><stop offset="0.6" stop-color="#151514"/><stop offset="1" stop-color="#151514"/></linearGradient></defs>' +
    '<rect width="640" height="360" fill="url(#g)"/>' +
    '<circle cx="540" cy="50" r="190" fill="#ff5b22" opacity="0.22"/>' +
    '<circle cx="90" cy="330" r="150" fill="#ff5b22" opacity="0.1"/>' +
    '<rect x="48" y="48" width="54" height="54" rx="15" fill="#ff5b22"/>' +
    '<path d="M75 61v24m0 0 9-9m-9 9-9-9" stroke="#1d0d05" stroke-width="4.5" fill="none" stroke-linecap="round" stroke-linejoin="round"/>' +
    '<text x="48" y="170" font-family="Arial, sans-serif" font-size="58" font-weight="700" fill="#f4f0e6">NAZZIL</text>' +
    '<text x="48" y="212" font-family="monospace" font-size="19" fill="#ff5b22" letter-spacing="4">DAY 04 / 30</text>' +
    '<rect x="48" y="252" width="190" height="6" rx="3" fill="#f4f0e6" opacity="0.25"/>' +
    '<rect x="48" y="252" width="72" height="6" rx="3" fill="#ff5b22"/>' +
    '</svg>'
  );

  function safeTitle(title) {
    return String(title || 'media').replace(/[\\/:*?"<>|]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80) || 'media';
  }

  /* ---------- محاكاة وضع المتصفح ---------- */
  var mockProgressHandler = null;
  var mockJobs = {};

  function demoTitleFor(url) {
    var low = String(url).toLowerCase();
    if (low.indexOf('instagram') !== -1) return 'ريل انستغرام — كواليس المشروع الرابع';
    if (low.indexOf('tiktok') !== -1) return 'فكرة مشروع كل يوم في 30 ثانية';
    if (low.indexOf('soundcloud') !== -1 || low.indexOf('spotify') !== -1) return 'أغنية تجريبية — صوت نقي';
    if (low.indexOf('twitter') !== -1 || low.indexOf('x.com') !== -1) return 'مقطع من إكس — تجربة التنزيل';
    return 'كيف تسوي مشروع كل يوم | اليوم الرابع';
  }

  var DEMO_TOOLS = {
    ytDlp: 'C:\\Users\\Admin\\AppData\\Local\\Nazzil\\bin\\yt-dlp.exe',
    ffmpeg: 'C:\\Users\\Admin\\AppData\\Local\\Nazzil\\bin\\ffmpeg.exe',
    ytDlpVersion: '2026.12.21',
    ffmpegVersion: 'ffmpeg version 7.1',
    toolsDir: 'C:\\Users\\Admin\\AppData\\Local\\Nazzil\\bin',
    downloadDir: 'C:\\Users\\Admin\\Downloads\\Nazzil'
  };

  function mockEmit(payload) {
    if (typeof mockProgressHandler === 'function') mockProgressHandler(payload);
  }

  function mockCall(cmd, args) {
    args = args || {};
    return new Promise(function (resolve, reject) {
      if (cmd === 'check_tools') {
        return sleep(350).then(function () { resolve(Object.assign({}, DEMO_TOOLS)); });
      }
      if (cmd === 'setup_tools') {
        return sleep(1400).then(function () { resolve(Object.assign({}, DEMO_TOOLS)); });
      }
      if (cmd === 'fetch_info') {
        var url = String(args.url || '');
        return sleep(850).then(function () {
          var low = url.toLowerCase();
          var extractor = low.indexOf('instagram') !== -1 ? 'Instagram'
            : low.indexOf('tiktok') !== -1 ? 'TikTok'
            : low.indexOf('soundcloud') !== -1 ? 'SoundCloud'
            : (low.indexOf('twitter') !== -1 || low.indexOf('x.com') !== -1) ? 'Twitter'
            : 'Youtube';
          resolve({
            id: 'demo04',
            title: demoTitleFor(url),
            uploader: 'Hussien · 30 يوم',
            duration: 742,
            thumbnail: DEMO_THUMB,
            webpageUrl: url,
            extractor: extractor
          });
        });
      }
      if (cmd === 'start_download') {
        var req = args.req || {};
        var id = req.id;
        var isAudio = req.kind === 'audio';
        var ext = isAudio ? (req.audioFormat === 'm4a' ? 'm4a' : 'mp3') : 'mp4';
        var dir = req.dir || DEMO_TOOLS.downloadDir;
        var file = dir + '\\' + safeTitle(demoTitleFor(req.url)) + '.' + ext;
        var job = { percent: 0, cancelled: false, timers: [] };
        mockJobs[id] = job;

        var finish = function () {
          if (job.cancelled) return;
          mockEmit({ id: id, status: 'processing', percent: 100, speed: null, eta: null, total: null, file: file, error: null });
          var t = setTimeout(function () {
            if (job.cancelled) return;
            delete mockJobs[id];
            mockEmit({ id: id, status: 'done', percent: 100, speed: null, eta: null, total: null, file: file, error: null });
          }, 650);
          job.timers.push(t);
        };

        var tick = function () {
          if (job.cancelled) return;
          job.percent = Math.min(100, job.percent + 4 + Math.random() * 7);
          var speed = (1.1 + Math.random() * 3.4).toFixed(1) + 'MiB/s';
          var etaSec = Math.max(0, Math.round((100 - job.percent) / 8));
          var eta = '00:' + String(etaSec).padStart(2, '0');
          mockEmit({ id: id, status: 'downloading', percent: job.percent, speed: speed, eta: eta, total: '12.4MiB', file: null, error: null });
          if (job.percent >= 100) {
            job.timers.push(setTimeout(finish, 220));
          } else {
            job.timers.push(setTimeout(tick, 170 + Math.random() * 120));
          }
        };

        var start = setTimeout(tick, 380);
        job.timers.push(start);
        return resolve(null);
      }
      if (cmd === 'cancel_download') {
        var cj = mockJobs[args.id];
        if (cj) {
          cj.cancelled = true;
          cj.timers.forEach(clearTimeout);
          delete mockJobs[args.id];
          setTimeout(function () { mockEmit({ id: args.id, status: 'cancelled', percent: cj.percent }); }, 60);
        }
        return resolve(null);
      }
      if (cmd === 'pick_folder') {
        return sleep(150).then(function () { resolve(null); });
      }
      if (cmd === 'read_clipboard') {
        if (navigator.clipboard && navigator.clipboard.readText) {
          return navigator.clipboard.readText().then(resolve).catch(function () { resolve(''); });
        }
        return resolve('');
      }
      if (cmd === 'open_folder' || cmd === 'reveal_file') {
        return resolve(null);
      }
      return reject('أمر غير معروف: ' + cmd);
    });
  }

  function call(cmd, args) {
    if (native) return window.__TAURI__.core.invoke(cmd, args || {});
    return mockCall(cmd, args || {});
  }

  function onProgress(handler) {
    if (native && window.__TAURI__ && window.__TAURI__.event && window.__TAURI__.event.listen) {
      window.__TAURI__.event.listen('nazzil-progress', function (event) {
        handler(event.payload);
      }).catch(function () {});
    } else {
      mockProgressHandler = handler;
    }
  }

  /* ============ الحالة ============ */
  var state = {
    url: '',
    kind: 'video',
    quality: 'best',
    audio: 'mp3',
    dir: '',
    info: null,
    infoState: 'idle',
    previewFor: '',
    fetchTimer: null,
    fetching: false,
    fetchSeq: 0,
    queue: [],
    history: [],
    tools: null,
    setupBusy: false
  };

  /* ============ عناصر الواجهة ============ */
  var input = $('#url-input');
  var btnClear = $('#btn-clear');
  var btnPaste = $('#btn-paste');
  var btnDownload = $('#btn-download');
  var btnDownloadLabel = $('#btn-download-label');
  var btnFetch = $('#btn-fetch');
  var previewSlot = $('#preview-slot');
  var preview = $('#preview');
  var formMsg = $('#form-msg');
  var destPath = $('#dest-path');
  var queuePanel = $('#queue-panel');
  var queueList = $('#queue-list');
  var queueCount = $('#queue-count');
  var navCount = $('#nav-count');
  var historyList = $('#history-list');
  var historyCount = $('#history-count');
  var navHistoryCount = $('#nav-history-count');
  var btnSetup = $('#btn-setup');
  var toolYtdlp = $('#tool-ytdlp');
  var toolFfmpeg = $('#tool-ffmpeg');
  var toolsDot = $('#tools-dot');
  var toolsNote = $('#tools-note');
  var netPill = $('#net-pill');
  var netText = $('#net-text');
  var toastEl = $('#toast');
  var mainEl = $('#main');

  /* ============ أدوات عامة ============ */
  function escapeHtml(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function errText(err) {
    if (!err) return 'صار خطأ غير متوقع.';
    if (typeof err === 'string') return err.replace(/^ERROR:\s*/i, '').trim();
    if (err.message) return String(err.message);
    return String(err);
  }

  function isValidUrl(raw) {
    var s = String(raw || '').trim();
    if (s.length < 10 || s.length > 2048 || /\s/.test(s)) return false;
    try {
      var u = new URL(s);
      return u.protocol === 'http:' || u.protocol === 'https:';
    } catch (e) {
      return false;
    }
  }

  function formatDuration(seconds) {
    var total = Math.max(0, Math.round(Number(seconds) || 0));
    if (!total) return '';
    var h = Math.floor(total / 3600);
    var m = Math.floor((total % 3600) / 60);
    var s = total % 60;
    if (h > 0) return h + ':' + String(m).padStart(2, '0') + ':' + String(s).padStart(2, '0');
    return m + ':' + String(s).padStart(2, '0');
  }

  function timeAgo(ts) {
    var diff = Math.max(0, Date.now() - Number(ts || 0));
    var min = Math.floor(diff / 60000);
    if (min < 1) return 'الآن';
    if (min < 60) return 'قبل ' + min + ' دقيقة';
    var hr = Math.floor(min / 60);
    if (hr < 24) return 'قبل ' + hr + ' ساعة';
    var day = Math.floor(hr / 24);
    if (day === 1) return 'أمس';
    if (day < 30) return 'قبل ' + day + ' يوم';
    var d = new Date(Number(ts));
    return d.toLocaleDateString('ar-IQ', { month: 'short', day: 'numeric' });
  }

  function extOf(file) {
    var m = String(file || '').match(/\.([a-zA-Z0-9]{2,5})$/);
    return m ? m[1].toLowerCase() : '';
  }

  function baseName(file) {
    var parts = String(file || '').split(/[\\/]/);
    return parts[parts.length - 1] || '';
  }

  function detectPlatform(url, extractor) {
    var low = (String(url || '') + ' ' + String(extractor || '')).toLowerCase();
    if (low.indexOf('instagram') !== -1) return 'Instagram';
    if (low.indexOf('tiktok') !== -1) return 'TikTok';
    if (low.indexOf('youtube') !== -1 || low.indexOf('youtu.be') !== -1) return 'YouTube';
    if (low.indexOf('twitter') !== -1 || low.indexOf('x.com') !== -1) return 'X / Twitter';
    if (low.indexOf('facebook') !== -1 || low.indexOf('fb.watch') !== -1) return 'Facebook';
    if (low.indexOf('soundcloud') !== -1) return 'SoundCloud';
    if (low.indexOf('snapchat') !== -1) return 'Snapchat';
    if (low.indexOf('reddit') !== -1) return 'Reddit';
    if (low.indexOf('vimeo') !== -1) return 'Vimeo';
    return extractor ? String(extractor) : 'Media';
  }

  var toastTimer = null;
  function showToast(message, ms) {
    toastEl.textContent = message;
    toastEl.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { toastEl.hidden = true; }, ms || 2400);
  }

  function setMsg(message, kind) {
    if (!message) { clearMsg(); return; }
    formMsg.className = 'form-msg' + (kind === 'info' ? ' is-info' : '');
    formMsg.innerHTML = '<svg><use href="#i-' + (kind === 'info' ? 'check' : 'alert') + '"/></svg><span>' + escapeHtml(message) + '</span>';
    formMsg.hidden = false;
  }
  function clearMsg() {
    formMsg.hidden = true;
    formMsg.innerHTML = '';
  }

  /* ============ النافذة ============ */
  function winAct(action) {
    if (!tauriWin) return;
    try {
      var p = tauriWin[action]();
      if (p && p.catch) p.catch(function () {});
    } catch (e) { /* وضع المعاينة */ }
  }

  $('#win-min').addEventListener('click', function () { winAct('minimize'); });
  $('#win-max').addEventListener('click', function () { winAct('toggleMaximize'); });
  $('#win-close').addEventListener('click', function () { winAct('close'); });

  $('#titlebar').addEventListener('mousedown', function (e) {
    if (!tauriWin) return;
    if (e.target.closest('button')) return;
    if (e.buttons === 1) {
      try { tauriWin.startDragging(); } catch (err) { /* ignore */ }
    }
  });

  /* ============ الأدوات ============ */
  function renderTools() {
    var t = state.tools;
    if (!t) {
      toolsDot.className = 'tools-dot is-loading';
      toolYtdlp.textContent = 'جاري الفحص…';
      toolFfmpeg.textContent = 'جاري الفحص…';
      toolYtdlp.className = 'tool-state';
      toolFfmpeg.className = 'tool-state';
      btnSetup.hidden = true;
      toolsNote.hidden = true;
      return;
    }

    var hasYt = !!t.ytDlp;
    var hasFf = !!t.ffmpeg;

    toolYtdlp.textContent = hasYt ? 'جاهز' : 'مو مثبت';
    toolYtdlp.className = 'tool-state ' + (hasYt ? 'is-ok' : 'is-bad');
    toolYtdlp.title = hasYt ? (t.ytDlpVersion || t.ytDlp || '') : 'اضغط تجهيز الأدوات';
    toolFfmpeg.textContent = hasFf ? 'جاهز' : 'مو مثبت';
    toolFfmpeg.className = 'tool-state ' + (hasFf ? 'is-ok' : 'is-bad');
    toolFfmpeg.title = hasFf ? (t.ffmpegVersion || t.ffmpeg || '') : 'تحتاجه لتحويل MP3 والدمج';

    if (state.setupBusy) {
      toolsDot.className = 'tools-dot is-loading';
      btnSetup.hidden = false;
      btnSetup.disabled = true;
      btnSetup.classList.add('is-busy');
      btnSetup.querySelector('span').textContent = 'جاري التجهيز…';
      toolsNote.hidden = false;
      toolsNote.textContent = 'ينزل yt-dlp و ffmpeg أول مرة… لا تسكّر التطبيق.';
    } else if (!hasYt || !hasFf) {
      toolsDot.className = 'tools-dot is-bad';
      btnSetup.hidden = false;
      btnSetup.disabled = false;
      btnSetup.classList.remove('is-busy');
      btnSetup.querySelector('span').textContent = (!hasYt && !hasFf) ? 'تجهيز الأدوات' : 'تجهيز الناقص';
      toolsNote.hidden = false;
      toolsNote.textContent = 'أول مرة تحتاج تنزيل الأدوات مرة واحدة.';
    } else {
      toolsDot.className = 'tools-dot is-ok';
      btnSetup.hidden = true;
      btnSetup.disabled = false;
      btnSetup.classList.remove('is-busy');
      toolsNote.hidden = true;
    }

    syncAudioChips();
    updateDownloadButton();
    refreshNet();
  }

  async function refreshTools() {
    try {
      state.tools = await call('check_tools');
      if (!state.dir) {
        var saved = '';
        try { saved = localStorage.getItem(DIR_KEY) || ''; } catch (e) { saved = ''; }
        state.dir = saved || state.tools.downloadDir || '';
        renderDest();
      }
    } catch (e) {
      state.tools = null;
      setMsg('تعذّر فحص أدوات التشغيل: ' + errText(e));
    }
    renderTools();
  }

  async function setupTools() {
    if (state.setupBusy) return false;
    state.setupBusy = true;
    clearMsg();
    renderTools();
    try {
      var t = await call('setup_tools');
      state.tools = t;
      state.setupBusy = false;
      renderTools();
      showToast('الأدوات جاهزة ✓');
      return true;
    } catch (e) {
      state.setupBusy = false;
      renderTools();
      var message = errText(e);
      setMsg(message);
      showToast(message, 3200);
      return false;
    }
  }

  btnSetup.addEventListener('click', async function () {
    var ok = await setupTools();
    if (ok && isValidUrl(state.url) && !state.info) autoFetch();
  });

  /* ============ النوع والجودة ============ */
  function syncAudioChips() {
    var hasFf = !state.tools || !!state.tools.ffmpeg;
    $$('#quality-audio .q-chip').forEach(function (chip) {
      var isMp3 = chip.getAttribute('data-audio') === 'mp3';
      chip.disabled = isMp3 && !hasFf;
      chip.title = (isMp3 && !hasFf) ? 'MP3 يحتاج ffmpeg — جهّز الأدوات أو اختر M4A' : '';
    });
    if (!hasFf && state.audio === 'mp3') state.audio = 'm4a';
    $$('#quality-audio .q-chip').forEach(function (chip) {
      chip.classList.toggle('is-active', chip.getAttribute('data-audio') === state.audio);
    });
  }

  $$('.seg-btn').forEach(function (btn) {
    btn.addEventListener('click', function () {
      state.kind = btn.getAttribute('data-kind') === 'audio' ? 'audio' : 'video';
      $$('.seg-btn').forEach(function (b) {
        var active = b === btn;
        b.classList.toggle('is-active', active);
        b.setAttribute('aria-selected', active ? 'true' : 'false');
      });
      $('#quality-video').hidden = state.kind === 'audio';
      $('#quality-audio').hidden = state.kind !== 'audio';
      input.placeholder = state.kind === 'audio'
        ? 'https://soundcloud.com/artist/track'
        : 'https://www.youtube.com/watch?v=...';
      syncAudioChips();
      updateDownloadButton();
    });
  });

  $$('#quality-video .q-chip').forEach(function (chip) {
    chip.addEventListener('click', function () {
      state.quality = chip.getAttribute('data-quality') || 'best';
      $$('#quality-video .q-chip').forEach(function (c) { c.classList.toggle('is-active', c === chip); });
    });
  });

  $$('#quality-audio .q-chip').forEach(function (chip) {
    chip.addEventListener('click', function () {
      if (chip.disabled) return;
      state.audio = chip.getAttribute('data-audio') || 'mp3';
      $$('#quality-audio .q-chip').forEach(function (c) { c.classList.toggle('is-active', c === chip); });
      updateDownloadButton();
    });
  });

  function updateDownloadButton() {
    var valid = isValidUrl(state.url);
    btnDownload.disabled = !valid || state.setupBusy;
    btnDownload.classList.toggle('is-busy', state.setupBusy);
    if (state.setupBusy) {
      btnDownloadLabel.textContent = 'جهّز الأدوات…';
    } else if (state.kind === 'audio') {
      btnDownloadLabel.textContent = state.audio === 'm4a' ? 'نزّل M4A' : 'نزّل MP3';
    } else {
      btnDownloadLabel.textContent = 'نزّل الفيديو';
    }
  }

  /* ============ مجلد الحفظ ============ */
  function renderDest() {
    destPath.textContent = state.dir || '…';
    destPath.title = state.dir || '';
  }

  $('#dest-pick').addEventListener('click', async function () {
    if (!native) {
      showToast('تغيير المجلد متاح داخل التطبيق.');
      return;
    }
    try {
      var picked = await call('pick_folder', { current: state.dir || '' });
      if (picked) {
        state.dir = picked;
        try { localStorage.setItem(DIR_KEY, picked); } catch (e) { /* ignore */ }
        renderDest();
        showToast('تغيّر مجلد الحفظ.');
      }
    } catch (e) {
      showToast(errText(e), 2800);
    }
  });

  /* ============ حقل الرابط ============ */
  function hidePreview() {
    previewSlot.hidden = true;
    preview.className = 'preview';
    preview.innerHTML = '';
  }

  function updateFetchBtn() {
    var show = isValidUrl(state.url);
    btnFetch.hidden = !show;
    btnFetch.disabled = state.fetching || state.setupBusy;
    btnFetch.classList.toggle('is-busy', state.fetching);
    var label = btnFetch.querySelector('span');
    label.textContent = (state.infoState === 'ready' && state.previewFor === state.url)
      ? 'تحديث المعلومات'
      : (state.fetching ? 'جاري الجلب…' : 'جيب المعلومات');
  }

  function resetInfo() {
    state.fetchSeq++;
    state.fetching = false;
    state.info = null;
    state.infoState = 'idle';
    state.previewFor = '';
    hidePreview();
  }

  function onUrlInput() {
    var raw = input.value;
    state.url = raw.trim();
    btnClear.hidden = raw.length === 0;
    clearTimeout(state.fetchTimer);
    clearMsg();

    if (state.url !== state.previewFor) resetInfo();

    updateDownloadButton();
    updateFetchBtn();
    refreshNet();

    if (isValidUrl(state.url)) {
      state.fetchTimer = setTimeout(function () { autoFetch(); }, 650);
    }
  }

  input.addEventListener('input', onUrlInput);
  input.addEventListener('keydown', function (e) {
    if (e.key === 'Enter') {
      e.preventDefault();
      if (isValidUrl(state.url)) handleDownload();
    }
  });

  btnClear.addEventListener('click', function () {
    input.value = '';
    onUrlInput();
    input.focus();
  });

  async function pasteFromClipboard() {
    var text = '';
    try {
      text = await call('read_clipboard');
    } catch (e) {
      try {
        text = (navigator.clipboard && navigator.clipboard.readText) ? await navigator.clipboard.readText() : '';
      } catch (err) { text = ''; }
    }
    text = String(text || '').trim();
    if (!text) {
      showToast('الحافظة فارغة — الصق بـ Ctrl+V داخل الحقل.');
      input.focus();
      return;
    }
    var match = text.match(/https?:\/\/[^\s]+/i);
    if (match) text = match[0];
    input.value = text;
    onUrlInput();
    input.focus();
  }

  btnPaste.addEventListener('click', pasteFromClipboard);

  /* ============ جلب المعلومات ============ */
  async function autoFetch() {
    if (!isValidUrl(state.url)) return;
    if (!state.tools) await refreshTools();
    if (!isValidUrl(state.url)) return;
    if (!state.tools || !state.tools.ytDlp) {
      updateFetchBtn();
      return;
    }
    doFetch();
  }

  function renderPreviewSkeleton() {
    previewSlot.hidden = false;
    preview.className = 'preview is-loading';
    preview.innerHTML =
      '<div class="pv-thumb"></div>' +
      '<div class="pv-meta">' +
        '<div class="sk-line sk-sm"></div>' +
        '<div class="sk-line sk-title"></div>' +
        '<div class="sk-line" style="width:58%"></div>' +
      '</div>';
  }

  function renderPreviewError(message) {
    previewSlot.hidden = false;
    preview.className = 'preview';
    preview.innerHTML =
      '<div class="pv-error"><svg><use href="#i-alert"/></svg><span>' + escapeHtml(message) + '</span></div>';
  }

  function renderPreview() {
    var info = state.info;
    if (!info) { hidePreview(); return; }
    var platform = detectPlatform(info.webpageUrl || state.url, info.extractor);
    var duration = formatDuration(info.duration);
    var subParts = [];
    if (info.uploader) subParts.push(info.uploader);
    var imgHtml = info.thumbnail
      ? '<img src="' + escapeHtml(info.thumbnail) + '" alt="" referrerpolicy="no-referrer">'
      : '<div class="pv-fallback"><svg><use href="#i-play"/></svg></div>';

    previewSlot.hidden = false;
    preview.className = 'preview';
    preview.innerHTML =
      '<div class="pv-thumb">' + imgHtml +
        (duration ? '<span class="pv-duration">' + escapeHtml(duration) + '</span>' : '') +
      '</div>' +
      '<div class="pv-meta">' +
        '<span class="pv-platform" dir="ltr">' + escapeHtml(platform) + '</span>' +
        '<h3 class="pv-title">' + escapeHtml(info.title || 'بدون عنوان') + '</h3>' +
        '<p class="pv-sub">' + escapeHtml(subParts.join(' · ') || 'جاهز للتنزيل') + '</p>' +
      '</div>';

    var img = preview.querySelector('img');
    if (img) {
      img.addEventListener('error', function () {
        var fallback = document.createElement('div');
        fallback.className = 'pv-fallback';
        fallback.innerHTML = '<svg><use href="#i-play"/></svg>';
        if (img.parentNode) img.parentNode.replaceChild(fallback, img);
      });
    }
  }

  async function doFetch() {
    if (!isValidUrl(state.url)) return;
    if (!state.tools || !state.tools.ytDlp) return;
    var url = state.url;
    var seq = ++state.fetchSeq;
    state.fetching = true;
    state.info = null;
    state.infoState = 'loading';
    state.previewFor = url;
    clearMsg();
    renderPreviewSkeleton();
    updateFetchBtn();
    refreshNet();

    try {
      var info = await call('fetch_info', { url: url });
      if (seq !== state.fetchSeq) return;
      state.info = info;
      state.infoState = 'ready';
      state.fetching = false;
      renderPreview();
      updateFetchBtn();
      refreshNet();
    } catch (e) {
      if (seq !== state.fetchSeq) return;
      state.info = null;
      state.infoState = 'error';
      state.fetching = false;
      state.previewError = errText(e);
      renderPreviewError(state.previewError);
      updateFetchBtn();
      refreshNet();
    }
  }

  btnFetch.addEventListener('click', async function () {
    if (!isValidUrl(state.url)) return;
    if (!state.tools || !state.tools.ytDlp) {
      var ok = await setupTools();
      if (!ok) return;
    }
    doFetch();
  });

  /* ============ التنزيل ============ */
  function kindLabel(item) {
    if (item.kind === 'audio') return 'صوت · ' + String(item.audio || 'mp3').toUpperCase();
    var q = item.quality === 'best' ? 'أفضل جودة' : (item.quality + 'p');
    return 'فيديو · ' + q;
  }

  function platformForItem(item) {
    return item.platform || detectPlatform(item.url, '');
  }

  function guessTitle(url) {
    try {
      var u = new URL(url);
      return platformForItem({ url: url }) + ' — ' + u.hostname.replace(/^www\./, '');
    } catch (e) {
      return 'وسائط';
    }
  }

  function isActive(status) {
    return status === 'queued' || status === 'downloading' || status === 'processing';
  }

  function anyActive() {
    return state.queue.some(function (q) { return isActive(q.status); });
  }

  async function launchJob(opts) {
    var url = String(opts.url || '').trim();
    if (!isValidUrl(url)) {
      setMsg('الرابط غير صالح.');
      return;
    }
    if (!state.dir) {
      setMsg('حدد مجلد الحفظ أول.');
      return;
    }

    var kind = opts.kind === 'audio' ? 'audio' : 'video';
    var audio = opts.audio === 'm4a' ? 'm4a' : 'mp3';
    if (kind === 'audio' && state.tools && !state.tools.ffmpeg) audio = 'm4a';
    var quality = kind === 'audio' ? 'best' : (['1080', '720', '480'].indexOf(opts.quality) !== -1 ? opts.quality : 'best');

    var id = 'j' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    var item = {
      id: id,
      title: opts.title || guessTitle(url),
      url: url,
      kind: kind,
      quality: quality,
      audio: audio,
      dir: state.dir,
      status: 'queued',
      percent: 0,
      speed: null,
      eta: null,
      total: null,
      file: null,
      error: null,
      platform: opts.platform || detectPlatform(url, state.info && state.info.extractor),
      createdAt: Date.now()
    };
    state.queue.unshift(item);
    renderQueue();
    refreshNet();

    try {
      await call('start_download', {
        req: {
          id: item.id,
          url: item.url,
          kind: item.kind,
          quality: item.quality,
          audioFormat: item.audio,
          dir: item.dir
        }
      });
    } catch (e) {
      item.status = 'error';
      item.error = errText(e);
      renderQueue();
      refreshNet();
      setMsg(item.error);
      showToast(item.error, 3200);
    }
  }

  async function handleDownload() {
    if (!isValidUrl(state.url) || state.setupBusy) return;
    clearMsg();

    if (state.tools && !state.tools.ytDlp) {
      var ok = await setupTools();
      if (!ok) return;
    } else if (!state.tools) {
      await refreshTools();
      if (!state.tools || !state.tools.ytDlp) {
        var ok2 = await setupTools();
        if (!ok2) return;
      }
    }

    var url = state.url;
    var title = (state.info && state.previewFor === url && state.info.title) ? state.info.title : guessTitle(url);

    await launchJob({
      url: url,
      kind: state.kind,
      quality: state.quality,
      audio: state.audio,
      title: title,
      platform: detectPlatform(url, state.info && state.info.extractor)
    });
  }

  btnDownload.addEventListener('click', handleDownload);

  /* ============ قائمة التنزيل ============ */
  function queueClass(item) {
    var cls = 'q-item' + (item.status === 'done' ? ' is-done'
      : item.status === 'error' ? ' is-error'
      : item.status === 'cancelled' ? ' is-cancelled'
      : item.status === 'processing' ? ' is-processing' : '');
    if (item.status === 'downloading' && !(item.percent > 0)) cls += ' is-indeterminate';
    return cls;
  }

  function pctTextFor(item, barWidth) {
    if (item.status === 'queued') return '…';
    if (item.status === 'done') return '100%';
    if (item.status === 'error') return 'فشل';
    if (item.status === 'cancelled') return 'ملغي';
    return Math.floor(barWidth) + '%';
  }

  function metaHtmlFor(item) {
    if (isActive(item.status)) {
      var bits = ['<span>' + escapeHtml(kindLabel(item)) + '</span>'];
      if (item.status === 'processing') {
        bits.push('<span class="dot"></span><span>جاري الدمج والتحويل…</span>');
      } else if (item.status === 'queued') {
        bits.push('<span class="dot"></span><span>بالانتظار…</span>');
      } else {
        if (item.speed) bits.push('<span class="dot"></span><span class="mono">' + escapeHtml(item.speed) + '</span>');
        if (item.eta) bits.push('<span class="dot"></span><span>متبقي ' + escapeHtml(item.eta) + '</span>');
        if (item.total) bits.push('<span class="dot"></span><span class="mono">' + escapeHtml(item.total) + '</span>');
      }
      return bits.join('');
    }
    if (item.status === 'done') {
      var ext = extOf(item.file);
      return '<span>' + escapeHtml(kindLabel(item)) + '</span>' +
        (ext ? '<span class="dot"></span><span class="mono">' + escapeHtml(ext.toUpperCase()) + '</span>' : '') +
        '<span class="dot"></span><span>' + escapeHtml(item.file ? baseName(item.file) : 'خلص التنزيل') + '</span>';
    }
    return '<span>' + escapeHtml(kindLabel(item)) + '</span>';
  }

  function queueItemHtml(item) {
    var active = isActive(item.status);
    var iconId = item.kind === 'audio' ? 'i-music' : 'i-video';
    if (item.status === 'done') iconId = 'i-check';
    if (item.status === 'error') iconId = 'i-alert';
    if (item.status === 'cancelled') iconId = 'i-x';

    var barWidth = Math.max(0, Math.min(100, Number(item.percent) || 0));
    var pctText = pctTextFor(item, barWidth);
    var errorHtml = '';
    if (item.status === 'error' && item.error) {
      errorHtml = '<div class="q-error-text">' + escapeHtml(item.error) + '</div>';
    }

    var actions = '';
    if (active) {
      actions = '<button class="q-btn icon" data-q-cancel="' + escapeHtml(item.id) + '" title="إلغاء"><svg><use href="#i-x"/></svg></button>';
    } else if (item.status === 'done') {
      actions =
        '<button class="q-btn" data-q-reveal="' + escapeHtml(item.id) + '" title="إظهار الملف"><svg><use href="#i-folder"/></svg><span>عرض</span></button>' +
        '<button class="q-btn icon" data-q-remove="' + escapeHtml(item.id) + '" title="إزالة من القائمة"><svg><use href="#i-x"/></svg></button>';
    } else {
      actions =
        '<button class="q-btn" data-q-retry="' + escapeHtml(item.id) + '" title="حاول مرة ثانية"><svg><use href="#i-refresh"/></svg><span>إعادة</span></button>' +
        '<button class="q-btn icon" data-q-remove="' + escapeHtml(item.id) + '" title="إزالة"><svg><use href="#i-x"/></svg></button>';
    }

    return '<div class="' + queueClass(item) + '" data-qitem="' + escapeHtml(item.id) + '">' +
      '<div class="q-icon"><svg><use href="#' + iconId + '"/></svg></div>' +
      '<div class="q-body">' +
        '<div class="q-top"><span class="q-title">' + escapeHtml(item.title) + '</span><span class="q-pct mono">' + escapeHtml(pctText) + '</span></div>' +
        '<div class="q-meta">' + metaHtmlFor(item) + '</div>' +
        errorHtml +
        '<div class="q-bar"><div class="q-fill" style="width:' + barWidth.toFixed(1) + '%"></div></div>' +
      '</div>' +
      '<div class="q-actions">' + actions + '</div>' +
    '</div>';
  }

  // تحديث العناصر الجارية بالمكان بدون إعادة بناء الأزرار (حتى ما يضيع ضغط الإلغاء).
  function updateQueueItemDom(item) {
    if (item.status === 'done' || item.status === 'error' || item.status === 'cancelled') {
      renderQueue();
      return;
    }
    var el = queueList.querySelector('[data-qitem="' + item.id + '"]');
    if (!el) { renderQueue(); return; }

    el.className = queueClass(item);
    var barWidth = Math.max(0, Math.min(100, Number(item.percent) || 0));
    var pctEl = el.querySelector('.q-pct');
    if (pctEl) pctEl.textContent = pctTextFor(item, barWidth);
    var metaEl = el.querySelector('.q-meta');
    if (metaEl) metaEl.innerHTML = metaHtmlFor(item);
    var fill = el.querySelector('.q-fill');
    if (fill) fill.style.width = barWidth.toFixed(1) + '%';
  }

  function renderQueue() {
    var count = state.queue.length;
    queueCount.textContent = String(count);
    navCount.textContent = String(count);
    navCount.classList.toggle('is-hot', anyActive());

    if (!count) {
      queuePanel.hidden = true;
      queueList.innerHTML = '';
      return;
    }
    queuePanel.hidden = false;
    queueList.innerHTML = state.queue.map(queueItemHtml).join('');
  }

  function findQueueItem(id) {
    for (var i = 0; i < state.queue.length; i++) {
      if (state.queue[i].id === id) return state.queue[i];
    }
    return null;
  }

  queueList.addEventListener('click', async function (e) {
    var target = e.target.closest('button');
    if (!target) return;

    var cancelId = target.getAttribute('data-q-cancel');
    if (cancelId && !target.disabled) {
      target.disabled = true;
      try { await call('cancel_download', { id: cancelId }); }
      catch (err) { showToast(errText(err)); }
      return;
    }

    var revealId = target.getAttribute('data-q-reveal');
    if (revealId) {
      var ritem = findQueueItem(revealId);
      if (!ritem || !ritem.file) { showToast('الملف مو موجود.'); return; }
      revealPath(ritem.file);
      return;
    }

    var removeId = target.getAttribute('data-q-remove');
    if (removeId) {
      state.queue = state.queue.filter(function (q) { return q.id !== removeId; });
      renderQueue();
      refreshNet();
      return;
    }

    var retryId = target.getAttribute('data-q-retry');
    if (retryId && !target.disabled) {
      var old = findQueueItem(retryId);
      if (!old) return;
      target.disabled = true;
      state.queue = state.queue.filter(function (q) { return q.id !== retryId; });
      renderQueue();
      refreshNet();
      launchJob({
        url: old.url,
        kind: old.kind,
        quality: old.quality,
        audio: old.audio,
        title: old.title,
        platform: old.platform
      });
    }
  });

  $('#btn-clear-done').addEventListener('click', function () {
    state.queue = state.queue.filter(function (q) { return isActive(q.status); });
    renderQueue();
    refreshNet();
  });

  /* ============ استقبال التقدّم ============ */
  function handleProgress(payload) {
    if (!payload || !payload.id) return;
    var item = findQueueItem(payload.id);
    if (!item) return;

    if (payload.status) item.status = payload.status;
    if (typeof payload.percent === 'number') item.percent = Math.max(0, Math.min(100, payload.percent));
    if (payload.speed) item.speed = payload.speed;
    if (payload.eta) item.eta = payload.eta;
    if (payload.total) item.total = payload.total;
    if (payload.file) item.file = payload.file;
    if (payload.error) item.error = payload.error;
    if (payload.status === 'done') item.percent = 100;

    if (payload.status === 'done' && !item.historyLogged) {
      item.historyLogged = true;
      addHistory(item);
      showToast('خلص التنزيل — الملف جاهز ✓');
    } else if (payload.status === 'error') {
      showToast(item.error || 'فشل التنزيل.', 3200);
    }

    updateQueueItemDom(item);
    refreshNet();
  }

  /* ============ آخر التنزيلات ============ */
  function loadHistory() {
    try {
      var raw = localStorage.getItem(HISTORY_KEY);
      var parsed = raw ? JSON.parse(raw) : [];
      state.history = Array.isArray(parsed) ? parsed.filter(function (h) { return h && h.url; }) : [];
    } catch (e) {
      state.history = [];
    }
  }

  function saveHistory() {
    try { localStorage.setItem(HISTORY_KEY, JSON.stringify(state.history.slice(0, 40))); } catch (e) { /* ignore */ }
  }

  function addHistory(item) {
    var entry = {
      id: item.id,
      title: item.title || (item.file ? baseName(item.file) : 'ملف'),
      url: item.url,
      kind: item.kind,
      quality: item.quality,
      audio: item.audio,
      file: item.file || '',
      dir: item.dir || state.dir,
      platform: platformForItem(item),
      at: Date.now()
    };
    state.history = state.history.filter(function (h) { return h.id !== entry.id; });
    state.history.unshift(entry);
    if (state.history.length > 40) state.history.length = 40;
    saveHistory();
    renderHistory();
  }

  function renderHistory() {
    var count = state.history.length;
    historyCount.textContent = String(count);
    navHistoryCount.textContent = String(count);

    if (!count) {
      historyList.innerHTML =
        '<div class="empty">' +
          '<svg><use href="#i-headphones"/></svg>' +
          '<b>بعد أول تنزيل</b>' +
          '<span>ملفاتك اللي تنزلها راح تظهر هنا.</span>' +
        '</div>';
      return;
    }

    historyList.innerHTML = state.history.map(function (h) {
      var isAudio = h.kind === 'audio';
      var ext = extOf(h.file);
      var meta = '<span>' + escapeHtml(isAudio ? 'صوت' : 'فيديو') + '</span>' +
        (ext ? '<span class="dot"></span><span class="mono">' + escapeHtml(ext.toUpperCase()) + '</span>' : '') +
        '<span class="dot"></span><span>' + escapeHtml(h.platform || detectPlatform(h.url, '')) + '</span>' +
        '<span class="dot"></span><span>' + escapeHtml(timeAgo(h.at)) + '</span>';
      return '<div class="h-item">' +
        '<div class="h-icon' + (isAudio ? ' is-audio' : '') + '"><svg><use href="#' + (isAudio ? 'i-music' : 'i-video') + '"/></svg></div>' +
        '<div class="h-body">' +
          '<div class="h-title">' + escapeHtml(h.title) + '</div>' +
          '<div class="h-meta">' + meta + '</div>' +
        '</div>' +
        '<div class="h-actions">' +
          '<button class="h-btn" data-h-reveal="' + escapeHtml(h.id) + '" title="عرض الملف"><svg><use href="#i-folder"/></svg></button>' +
          '<button class="h-btn" data-h-redownload="' + escapeHtml(h.id) + '" title="تنزيل مرة ثانية"><svg><use href="#i-refresh"/></svg></button>' +
          '<button class="h-btn" data-h-copy="' + escapeHtml(h.id) + '" title="نسخ الرابط"><svg><use href="#i-copy"/></svg></button>' +
        '</div>' +
      '</div>';
    }).join('');
  }

  function findHistoryItem(id) {
    for (var i = 0; i < state.history.length; i++) {
      if (state.history[i].id === id) return state.history[i];
    }
    return null;
  }

  function copyText(text) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      return navigator.clipboard.writeText(text).then(function () { return true; }).catch(function () { return false; });
    }
    try {
      var ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      var ok = document.execCommand('copy');
      document.body.removeChild(ta);
      return Promise.resolve(ok);
    } catch (e) {
      return Promise.resolve(false);
    }
  }

  historyList.addEventListener('click', async function (e) {
    var target = e.target.closest('button');
    if (!target) return;

    var revealId = target.getAttribute('data-h-reveal');
    if (revealId) {
      var h = findHistoryItem(revealId);
      if (!h) return;
      if (!h.file) { showToast('الملف مو موجود.'); return; }
      revealPath(h.file);
      return;
    }

    var copyId = target.getAttribute('data-h-copy');
    if (copyId) {
      var c = findHistoryItem(copyId);
      if (!c) return;
      var ok = await copyText(c.url);
      showToast(ok ? 'انسخ الرابط ✓' : 'تعذّر النسخ.');
      return;
    }

    var reId = target.getAttribute('data-h-redownload');
    if (reId && !target.disabled) {
      var old = findHistoryItem(reId);
      if (!old) return;
      target.disabled = true;
      input.value = old.url;
      state.url = old.url;
      btnClear.hidden = false;
      onUrlInput();
      mainEl.scrollTo({ top: 0, behavior: 'smooth' });
      launchJob({
        url: old.url,
        kind: old.kind,
        quality: old.quality,
        audio: old.audio,
        title: old.title,
        platform: old.platform
      });
    }
  });

  $('#btn-clear-history').addEventListener('click', function () {
    if (!state.history.length) return;
    state.history = [];
    saveHistory();
    renderHistory();
    showToast('انمسحت القائمة.');
  });

  /* ============ فتح الملفات ============ */
  async function revealPath(path) {
    if (!native) {
      showToast('وضع المعاينة — فتح المجلد متاح داخل التطبيق.');
      return;
    }
    try {
      await call('reveal_file', { path: path });
    } catch (e) {
      showToast(errText(e));
    }
  }

  /* ============ حالة الاتصال ============ */
  function refreshNet() {
    if (anyActive()) {
      netPill.className = 'net-pill is-busy';
      netText.textContent = 'جاري التنزيل';
      return;
    }
    if (state.fetching) {
      netPill.className = 'net-pill is-busy';
      netText.textContent = 'جاري جلب المعلومات';
      return;
    }
    if (state.setupBusy) {
      netPill.className = 'net-pill is-busy';
      netText.textContent = 'جاري التجهيز';
      return;
    }
    if (state.tools && (!state.tools.ytDlp || !state.tools.ffmpeg)) {
      netPill.className = 'net-pill is-bad';
      netText.textContent = 'الأدوات مو جاهزة';
      return;
    }
    netPill.className = 'net-pill';
    netText.textContent = 'جاهز';
  }

  /* ============ التنقل الجانبي ============ */
  $$('.nav-item').forEach(function (btn) {
    btn.addEventListener('click', function () {
      $$('.nav-item').forEach(function (b) { b.classList.toggle('is-active', b === btn); });
      var nav = btn.getAttribute('data-nav');
      if (nav === 'download') {
        mainEl.scrollTo({ top: 0, behavior: 'smooth' });
        setTimeout(function () { input.focus(); }, 180);
      } else if (nav === 'queue') {
        if (queuePanel.hidden) { showToast('قائمتك فاضية — ابدأ بأول تنزيل.'); return; }
        queuePanel.scrollIntoView({ behavior: 'smooth', block: 'start' });
      } else if (nav === 'history') {
        $('#history-panel').scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
    });
  });

  /* ============ اختصارات ============ */
  document.addEventListener('keydown', function (e) {
    var tag = (e.target && e.target.tagName || '').toLowerCase();
    var typing = tag === 'input' || tag === 'textarea';

    if (e.key === '/' && !typing) {
      e.preventDefault();
      input.focus();
      input.select();
    } else if (e.key === 'Escape') {
      if (!toastEl.hidden) { toastEl.hidden = true; return; }
      if (typing && input.value) {
        input.value = '';
        onUrlInput();
      }
    } else if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && isValidUrl(state.url)) {
      e.preventDefault();
      handleDownload();
    }
  });

  /* ============ الإقلاع ============ */
  function init() {
    loadHistory();
    renderHistory();
    renderQueue();
    renderDest();
    renderTools();
    refreshNet();
    updateFetchBtn();
    updateDownloadButton();

    onProgress(handleProgress);
    refreshTools();

    // إذا ثبّتنا الأدوات من نافذة ثانية أو من برنامج خارجي، نعيد الفحص عند رجوع التركيز.
    var lastFocusCheck = 0;
    window.addEventListener('focus', function () {
      var now = Date.now();
      if (state.setupBusy || now - lastFocusCheck < 1500) return;
      lastFocusCheck = now;
      if (!state.tools || !state.tools.ytDlp || !state.tools.ffmpeg) refreshTools();
    });

    if (tauriWin) {
      setTimeout(async function () {
        try { await tauriWin.show(); } catch (e) { /* ignore */ }
        try { await tauriWin.unminimize(); } catch (e) { /* ignore */ }
        try { await tauriWin.setFocus(); } catch (e) { /* ignore */ }
      }, 40);
    }
  }

  init();
})();
