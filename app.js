let isAdminUnlocked = false;
let logoTapCount = 0;
let logoTapTimer = null;
let lastRenderedCandidateSig = "";
const revealedSecretCards = new Set();
let qcAdminRevealAll = false;
const localVipVoteTracker = new Map();
let activeRevealTimer = null;
let openVoteTimer = null;
let bestRevealTimer = null;
let lastKnownVotingStatus = null;
let isOpeningVoteOnServer = false;

function escapeHtml(str) {
  return String(str || "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function maskTrailingClueUi(str) {
  const clean = String(str || "").trim();
  if (!clean) return "***";
  if (clean.length <= 2) return "*" + clean.slice(-1);
  return "*".repeat(clean.length - 2) + clean.slice(-2);
}

const QrSvgEngine = (() => {
  const GF_EXP = new Uint8Array(512), GF_LOG = new Uint8Array(256);
  let x = 1;
  for (let i = 0; i < 255; i++) { GF_EXP[i] = x; GF_LOG[x] = i; x <<= 1; if (x & 0x100) x ^= 0x11d; }
  for (let i = 255; i < 512; i++) GF_EXP[i] = GF_EXP[i - 255];
  const gfMul = (a, b) => (a === 0 || b === 0 ? 0 : GF_EXP[GF_LOG[a] + GF_LOG[b]]);

  function rsRemainder(dataBytes, ecCount) {
    let gen = [1];
    for (let i = 0; i < ecCount; i++) {
      const next = new Array(gen.length + 1).fill(0);
      for (let j = 0; j < gen.length; j++) { next[j] ^= gen[j]; next[j + 1] ^= gfMul(gen[j], GF_EXP[i]); }
      gen = next;
    }
    const res = new Uint8Array(dataBytes.length + ecCount);
    res.set(dataBytes);
    for (let i = 0; i < dataBytes.length; i++) {
      const coef = res[i];
      if (coef !== 0) for (let j = 0; j < gen.length; j++) res[i + j] ^= gfMul(gen[j], coef);
    }
    return res.slice(dataBytes.length);
  }

  const VERSIONS = [null, { size: 21, dataCw: 19, ecCw: 7, align: [] }, { size: 25, dataCw: 34, ecCw: 10, align: [6, 18] }, { size: 29, dataCw: 55, ecCw: 15, align: [6, 22] }, { size: 33, dataCw: 80, ecCw: 20, align: [6, 26] }, { size: 37, dataCw: 108, ecCw: 26, align: [6, 30] }];

  function renderSvg(text, pxSize = 230) {
    const bytes = new TextEncoder().encode(text);
    let ver = 1;
    while (ver < VERSIONS.length && bytes.length > VERSIONS[ver].dataCw - 2) ver++;
    if (ver >= VERSIONS.length) ver = VERSIONS.length - 1;
    const cfg = VERSIONS[ver], size = cfg.size, maxBytes = Math.min(bytes.length, cfg.dataCw - 2), bits = [];
    const pushBits = (val, len) => { for (let i = len - 1; i >= 0; i--) bits.push((val >>> i) & 1); };
    pushBits(0b0100, 4); pushBits(maxBytes, 8);
    for (let i = 0; i < maxBytes; i++) pushBits(bytes[i], 8);
    pushBits(0, Math.min(4, cfg.dataCw * 8 - bits.length));
    while (bits.length % 8 !== 0) bits.push(0);

    const dataCw = new Uint8Array(cfg.dataCw);
    for (let i = 0; i < bits.length / 8; i++) { let b = 0; for (let j = 0; j < 8; j++) b = (b << 1) | bits[i * 8 + j]; dataCw[i] = b; }
    for (let i = bits.length / 8, p = 0; i < cfg.dataCw; i++, p++) dataCw[i] = [0xec, 0x11][p % 2];
    const ecCw = rsRemainder(dataCw, cfg.ecCw), fullCw = new Uint8Array(cfg.dataCw + cfg.ecCw);
    fullCw.set(dataCw); fullCw.set(ecCw, cfg.dataCw);

    const modules = Array.from({ length: size }, () => new Int8Array(size)), isFunc = Array.from({ length: size }, () => new Uint8Array(size));
    const setFunc = (r, c, dark) => { if (r >= 0 && r < size && c >= 0 && c < size) { modules[r][c] = dark ? 1 : 0; isFunc[r][c] = 1; } };
    const drawFinder = (top, left) => { for (let r = -1; r <= 7; r++) for (let c = -1; c <= 7; c++) setFunc(top + r, left + c, (r >= 0 && r <= 6 && c >= 0 && c <= 6) && ((r >= 2 && r <= 4 && c >= 2 && c <= 4) || r === 0 || r === 6 || c === 0 || c === 6)); };
    drawFinder(0, 0); drawFinder(0, size - 7); drawFinder(size - 7, 0);
    if (cfg.align.length > 0) { const c = cfg.align[1]; for (let dr = -2; dr <= 2; dr++) for (let dc = -2; dc <= 2; dc++) setFunc(c + dr, c + dc, Math.max(Math.abs(dr), Math.abs(dc)) !== 1); }
    for (let i = 8; i < size - 8; i++) { setFunc(6, i, i % 2 === 0); setFunc(i, 6, i % 2 === 0); }
    for (let i = 0; i < 9; i++) if (i !== 6) { setFunc(8, i, 0); setFunc(i, 8, 0); }
    for (let i = 0; i < 8; i++) { setFunc(8, size - 1 - i, 0); setFunc(size - 1 - i, 8, 0); }
    setFunc(size - 8, 8, 1);

    let bitIdx = 0, upward = true;
    for (let right = size - 1; right >= 1; right -= 2) {
      if (right === 6) right = 5;
      for (let step = 0; step < size; step++) {
        const r = upward ? size - 1 - step : step;
        for (let dx = 0; dx < 2; dx++) {
          const c = right - dx;
          if (!isFunc[r][c]) {
            let bit = bitIdx < fullCw.length * 8 ? (fullCw[bitIdx >>> 3] >>> (7 - (bitIdx & 7))) & 1 : 0;
            bitIdx++;
            if ((r + c) % 2 === 0) bit ^= 1;
            modules[r][c] = bit;
          }
        }
      }
      upward = !upward;
    }
    const fmt = 0x77c4;
    for (let i = 0; i < 15; i++) {
      const bit = (fmt >>> (14 - i)) & 1;
      setFunc(8, i < 6 ? i : (i < 8 ? i + 1 : size - 15 + i), bit);
      setFunc(i < 8 ? size - 1 - i : (i < 9 ? 15 - i : 14 - i), 8, bit);
    }
    let rects = "";
    for (let r = 0; r < size; r++) for (let c = 0; c < size; c++) if (modules[r][c] === 1) rects += `<rect x="${c + 2}" y="${r + 2}" width="1" height="1"/>`;
    const vb = size + 4;
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${vb} ${vb}" width="${pxSize}" height="${pxSize}" shape-rendering="crispEdges"><rect width="${vb}" height="${vb}" fill="#fff"/><g fill="#04091a">${rects}</g></svg>`;
  }
  return { renderSvg };
})();

function getGoogleDriveId(rawUrl) {
  const url = String(rawUrl || "").trim();
  const driveMatch = url.match(/drive\.google\.com\/(?:file\/d\/|open\?id=|uc\?id=)([a-zA-Z0-9_-]+)/);
  return driveMatch && driveMatch[1] ? driveMatch[1] : null;
}

function getYouTubeId(rawUrl) {
  const url = String(rawUrl || "").trim();
  if (!url) return null;
  if (/^[a-zA-Z0-9_-]{11}$/.test(url)) return url;
  const patterns = [
    /(?:youtube\.com\/(?:watch\?v=|shorts\/|embed\/|live\/)|youtu\.be\/|youtube-nocookie\.com\/embed\/)([a-zA-Z0-9_-]{11})/,
    /[?&]v=([a-zA-Z0-9_-]{11})/
  ];
  for (const p of patterns) {
    const m = url.match(p);
    if (m && m[1]) return m[1];
  }
  return null;
}

function getExternalVideoUrl(rawUrl) {
  const url = String(rawUrl || "").trim();
  const driveId = getGoogleDriveId(url);
  if (driveId) return `https://drive.google.com/file/d/${driveId}/view`;
  const ytId = getYouTubeId(url);
  if (ytId) return `https://youtu.be/${ytId}`;
  return url;
}

function buildEmbedMedia(rawUrl, title = "Video Kandidat") {
  const url = String(rawUrl || "").trim();
  if (!url) return '<div class="video-empty-placeholder">Link video belum diisi panitia</div>';
  const safeTitle = escapeHtml(title);

  const driveId = getGoogleDriveId(url);
  if (driveId) {
    return `<iframe src="https://drive.google.com/file/d/${driveId}/preview" title="${safeTitle}" referrerpolicy="strict-origin-when-cross-origin" allow="autoplay; fullscreen" loading="lazy" allowfullscreen></iframe>`;
  }

  const ytId = getYouTubeId(url);
  if (ytId) {
    return `<iframe src="https://www.youtube-nocookie.com/embed/${ytId}?rel=0&playsinline=1" title="${safeTitle}" referrerpolicy="strict-origin-when-cross-origin" allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share" loading="lazy" allowfullscreen></iframe>`;
  }

  return `<video src="${escapeHtml(url)}" controls playsinline preload="metadata"></video>`;
}

function detectDeviceCookieHint() {
  const ua = navigator.userAgent || "";
  const isInApp = /FBAN|FBAV|Instagram|WhatsApp|Line\/|musical_ly|BytedanceWebview|TikTok|; wv\)/i.test(ua);
  const isIos = /iPhone|iPad|iPod/i.test(ua);
  const isAndroid = /Android/i.test(ua);

  if (isInApp) {
    return {
      shortMsg: "Terdeteksi <strong>browser dalam aplikasi</strong> — klik <strong>↗ Buka Video</strong> atau buka link di Chrome/Safari jika video gagal diputar.",
      detailHtml: "<strong>Rekomendasi perangkat Anda (Browser Aplikasi):</strong> Ketuk menu titik tiga (⋮) atau ikon kompas lalu pilih <em>Buka di Browser</em>, atau cukup tekan tombol <strong>↗ Buka Video</strong> pada tiap kartu kandidat."
    };
  }
  if (isIos) {
    return {
      shortMsg: "Pengguna <strong>iPhone/iPad</strong>: jika video gelap atau minta login, langsung klik tombol <strong>↗ Buka Video</strong> di kartu kandidat.",
      detailHtml: "<strong>Rekomendasi perangkat Anda (iPhone/iPad):</strong> Browser iOS membatasi cookie lintas situs. Solusi paling praktis tanpa mengubah pengaturan: tekan tombol <strong>↗ Buka Video</strong> pada kartu kandidat."
    };
  }
  if (isAndroid) {
    return {
      shortMsg: "Pengguna <strong>Android</strong>: aktifkan <strong>cookie pihak ketiga</strong> di Setelan situs Chrome, atau klik <strong>↗ Buka Video</strong>.",
      detailHtml: "<strong>Rekomendasi perangkat Anda (Android):</strong> Di Chrome, buka menu <strong>⋮ → Setelan → Setelan situs → Cookie pihak ketiga</strong> lalu izinkan untuk situs ini — atau langsung tekan <strong>↗ Buka Video</strong>."
    };
  }
  return {
    shortMsg: "Video gelap atau minta login? Klik <strong>ikon mata</strong> di kanan address bar untuk mengaktifkan <strong>third-party cookies</strong>, atau klik <strong>↗ Buka Video</strong>.",
    detailHtml: "<strong>Rekomendasi perangkat Anda (Laptop/PC):</strong> Klik <strong>ikon mata</strong> di sebelah kanan kolom alamat web, lalu aktifkan saklar <strong>Third-party cookies</strong> hingga berstatus <em>Allowed</em>."
  };
}

function openCookieHelpModal() {
  const modal = document.getElementById("cookie-help-modal");
  if (modal) modal.style.display = "flex";
}

function closeCookieHelpModal() {
  const modal = document.getElementById("cookie-help-modal");
  if (modal) modal.style.display = "none";
}

function initCookieHelpNotice() {
  const hint = detectDeviceCookieHint();
  const barMsg = document.getElementById("cookie-help-bar-msg");
  const tipBox = document.getElementById("cookie-device-tip");
  if (barMsg) barMsg.innerHTML = hint.shortMsg;
  if (tipBox) tipBox.innerHTML = hint.detailHtml;
  setTimeout(openCookieHelpModal, 350);
}

function saveVoterProfile() {
  localStorage.setItem("bca_2026_vname", document.getElementById("voter-name").value);
  localStorage.setItem("bca_2026_vunit", document.getElementById("voter-unit").value);
  syncVotingCardsState();
}

function loadVoterProfile() {
  const n = localStorage.getItem("bca_2026_vname");
  const u = localStorage.getItem("bca_2026_vunit");
  if (n) document.getElementById("voter-name").value = n;
  if (u) document.getElementById("voter-unit").value = u;
}

function revealAdminDoor() {
  const navAdmin = document.getElementById("nav-admin");
  if (navAdmin) navAdmin.style.display = "inline-block";
  switchView("admin");
}

function setupSecretAdminTrigger() {
  const params = new URLSearchParams(window.location.search);
  if (params.get("admin") === "1" || params.get("panitia") === "1") revealAdminDoor();
  const logo = document.getElementById("secret-logo-trigger");
  if (logo) {
    logo.addEventListener("click", () => {
      logoTapCount++;
      clearTimeout(logoTapTimer);
      if (logoTapCount >= 3) { logoTapCount = 0; revealAdminDoor(); }
      else logoTapTimer = setTimeout(() => { logoTapCount = 0; }, 900);
    });
  }
}

function switchView(view) {
  document.getElementById("view-vote").style.display = view === "vote" ? "block" : "none";
  document.getElementById("view-qc").style.display = view === "qc" ? "block" : "none";
  document.getElementById("view-admin").style.display = view === "admin" ? "block" : "none";
  document.getElementById("nav-vote").classList.toggle("active", view === "vote");
  document.getElementById("nav-qc").classList.toggle("active", view === "qc");
  document.getElementById("nav-admin").classList.toggle("active", view === "admin");

  if (view === "qc") renderQuickCount();
  if (view === "admin" && isAdminUnlocked) {
    renderAdminAccessControls();
    renderAdminCandidates();
    if (typeof renderAuditLogTable === "function") renderAuditLogTable();
  }
}

function checkNewLiveToast() {
  if (!appState.recentLogs || appState.recentLogs.length === 0) return;
  const latest = appState.recentLogs[0];
  if (latest && latest.id !== lastSeenLogId) {
    if (lastSeenLogId !== "") spawnLiveToast(latest.text);
    lastSeenLogId = latest.id;
  }
}

function spawnLiveToast(text) {
  const stack = document.getElementById("live-toast-stack");
  if (!stack) return;
  const str = String(text || "").trim();
  const legacyMatch = str.match(/^(.+?)\s*\((.+?)\)\s*memilih\s*".*"$/i);
  const safeMsg = legacyMatch ? `${maskTrailingClueUi(legacyMatch[1])} (${maskTrailingClueUi(legacyMatch[2])}) telah memberikan suara rahasia! 🤫` : str;
  const item = document.createElement("div");
  item.className = "live-toast";
  item.innerHTML = `⚡ <strong>LIVE VOTE:</strong> ${escapeHtml(safeMsg)}`;
  stack.prepend(item);
  setTimeout(() => { item.style.opacity = "0"; item.style.transition = "opacity 0.4s ease"; setTimeout(() => item.remove(), 400); }, 4200);
}

function updateSyncLabels(isConnected) {
  const label = document.getElementById("live-traffic-text");
  if (label) label.innerText = isConnected ? `LIVE TRAFFIC: ${Math.max(1, Number(liveOnlineCount) || 1)} ONLINE` : "LIVE TRAFFIC: OFFLINE";
  const qcLabel = document.getElementById("qc-sync-label");
  const adminStatus = document.getElementById("firebase-conn-status");
  const adminAlert = document.getElementById("admin-server-alert");

  if (isConnected) {
    if (qcLabel) { qcLabel.innerHTML = "🟢 Live Cloud Sync Aktif (Server Terlindungi)"; qcLabel.style.color = "#4ade80"; }
    if (adminStatus) adminStatus.innerText = "✅ Terhubung ke Secure Server (/api/vote)";
    if (adminAlert && !lastServerError) adminAlert.style.display = "none";
  } else {
    const errInfo = lastServerError ? ` (${escapeHtml(lastServerError)})` : "";
    if (qcLabel) { qcLabel.innerHTML = `🟡 Menghubungkan ke Server...${errInfo}`; qcLabel.style.color = "#f5b841"; }
    if (adminStatus) adminStatus.innerText = `⚠️ Gangguan koneksi${errInfo}`;
    if (adminAlert && lastServerError) { adminAlert.style.display = "block"; adminAlert.innerHTML = `⚠️ <strong>Info Server:</strong> ${escapeHtml(lastServerError)}`; }
  }
}

function showAdminError(msg) {
  const adminAlert = document.getElementById("admin-server-alert");
  if (adminAlert) { adminAlert.style.display = "block"; adminAlert.innerHTML = `⚠️ <strong>Gagal Menyimpan ke Server:</strong> ${escapeHtml(msg)}`; }
  alert(`Gagal menyimpan ke server:\n${msg}`);
}

function toggleCardSecret(candidateId) {
  if (!isAdminUnlocked) return;
  if (revealedSecretCards.has(candidateId)) revealedSecretCards.delete(candidateId);
  else revealedSecretCards.add(candidateId);
  syncVotingCardsState();
}

function countMyVotesInState(nameVal, unitVal, isVipMode) {
  const devId = getDeviceId();
  const normName = String(nameVal || "").trim().toLowerCase().replace(/\s+/g, " ");
  const normUnit = String(unitVal || "").trim().toLowerCase().replace(/\s+/g, " ");
  const votersObj = appState.voters && typeof appState.voters === "object" ? appState.voters : {};
  let count = 0;
  Object.entries(votersObj).forEach(([k, v]) => {
    if (!v || typeof v !== "object") return;
    const owner = v.devId || k.split("#")[0];
    const vName = String(v.name || "").trim().toLowerCase().replace(/\s+/g, " ");
    const vUnit = String(v.unit || "").trim().toLowerCase().replace(/\s+/g, " ");
    if (owner === devId || (normName && vName === normName && (isVipMode || !normUnit || vUnit === normUnit))) {
      count++;
    }
  });
  if (isVipMode && normName) {
    const localCount = Number(localVipVoteTracker.get(`${devId}|${normName}`)) || 0;
    if (localCount > count) count = localCount;
  }
  return count;
}

function renderAll() {
  renderVotingCardsStructure();
  syncVotingCardsState();
  renderQuickCount();
  if (isAdminUnlocked) {
    renderAdminAccessControls();
    renderAdminCandidates();
    if (typeof renderAuditLogTable === "function") renderAuditLogTable();
  }
}

function renderVotingCardsStructure() {
  const grid = document.getElementById("video-grid");
  if (!grid) return;

  const hideAll = !isAdminUnlocked && (Boolean(appState.viewClosed) || Boolean(appState.videosHidden));
  if (hideAll) {
    lastRenderedCandidateSig = "HIDDEN_VIEW";
    grid.innerHTML = `<div class="admin-card" style="grid-column:1/-1;text-align:center;padding:32px;"><h3>🔒 Akses Video Sedang Ditutup / Disembunyikan Panitia</h3><p style="font-size:13px;color:#94a3b8;margin-top:6px;">Silakan ikuti arahan panitia atau scan barcode sesi berikutnya.</p></div>`;
    return;
  }

  const candidates = Array.isArray(appState.candidates) ? appState.candidates : [];
  if (candidates.length === 0) {
    lastRenderedCandidateSig = "";
    grid.innerHTML = `<div class="admin-card" style="grid-column:1/-1;text-align:center;padding:32px;"><h3>⏳ Belum ada video peserta terdaftar.</h3></div>`;
    return;
  }

  const tieSet = new Set(Array.isArray(appState.tieCandidateIds) ? appState.tieCandidateIds : []);
  const filterTie = Boolean(appState.tieRevoteActive) && tieSet.size >= 2;
  const visibleList = filterTie ? candidates.filter(c => tieSet.has(c.id)) : candidates;

  const sig = visibleList.map(c => `${c.id}::${c.title}::${c.team}::${c.url}::${isAdminUnlocked ? 1 : 0}`).join("||");
  if (sig === lastRenderedCandidateSig) return;
  lastRenderedCandidateSig = sig;

  grid.innerHTML = visibleList.map((c, idx) => `
    <article class="video-card" id="video-card-${c.id}">
      <div class="video-frame-box">
        <span class="video-number-tag">KANDIDAT #${String(idx + 1).padStart(2, "0")}</span>
        ${buildEmbedMedia(c.url, c.title)}
      </div>
      <div class="card-body">
        <div class="card-meta-row">
          <div class="card-meta-text">
            <h3 class="card-title">${escapeHtml(c.title)}</h3>
            <div class="card-team">🏢 ${escapeHtml(c.team)}</div>
          </div>
          ${c.url ? `<a href="${escapeHtml(getExternalVideoUrl(c.url))}" target="_blank" rel="noopener noreferrer" class="video-ext-link-inline">↗ Buka Video</a>` : ""}
        </div>
        <div>
          <div class="card-footer">
            <div class="secret-vote-group" style="display:${isAdminUnlocked ? "inline-flex" : "none"};">
              <span class="vote-counter-pill" id="card-votes-${c.id}">🔥 *** Suara</span>
              <button type="button" class="btn-eye-toggle" id="card-eye-${c.id}" onclick="toggleCardSecret('${c.id}')" title="Tampilkan / Sembunyikan Jumlah Suara (Admin)">👁️</button>
            </div>
            <button type="button" class="btn-shimmer btn-primary" id="card-btn-${c.id}" onclick="castVote('${c.id}')">🗳️ Vote Video Ini</button>
          </div>
          <div class="card-barchart-box" style="display:${isAdminUnlocked ? "block" : "none"};">
            <div class="card-bar-meta">
              <span id="card-bar-label-${c.id}">Perolehan Suara (Klik 👁️ untuk intip)</span>
              <span class="card-bar-pct" id="card-bar-pct-${c.id}">***</span>
            </div>
            <div class="card-bar-track"><div class="card-bar-fill secret-masked" id="card-bar-fill-${c.id}"></div></div>
          </div>
        </div>
      </div>
    </article>
  `).join("");
}

function syncVotingCardsState() {
  const isClosed = appState.status === "CLOSED";
  const isVipMode = appState.voterMode !== "PARTICIPANT_WITH_UNIT";
  const maxVotes = isVipMode ? 3 : 1;
  const voterBar = document.getElementById("voter-bar-container");
  const unitGroup = document.getElementById("voter-unit-group");
  const heroDesc = document.getElementById("hero-mode-desc");
  const badge = document.getElementById("voter-status-badge");
  const tieSet = new Set(Array.isArray(appState.tieCandidateIds) ? appState.tieCandidateIds : []);
  const isTieMode = Boolean(appState.tieRevoteActive) && tieSet.size >= 2;

  if (voterBar && unitGroup) {
    unitGroup.style.display = isVipMode ? "none" : "flex";
    voterBar.classList.toggle("vip-single-col", isVipMode);
  }
  if (heroDesc) {
    if (isClosed) heroDesc.innerHTML = `Sesi voting saat ini telah <strong>DITUTUP</strong> oleh panitia. Terima kasih atas partisipasi Anda!`;
    else if (isTieMode) heroDesc.innerHTML = `⚖️ <strong>Sesi Vote Ulang Draw</strong> — Pilih salah satu video dengan nilai draw yang sedang dibuka.`;
    else if (isVipMode) heroDesc.innerHTML = `👔 <strong>Sesi Voting (VIP)</strong> — Pilih video terbaik pilihan Anda.`;
    else heroDesc.innerHTML = `👥 <strong>Sesi Voting Partisipan / Karyawan</strong> — Isi Nama &amp; Divisi/Unit Kerja, lalu klik <strong>Vote Video Ini</strong>.`;
  }

  const voterNameVal = (document.getElementById("voter-name")?.value || "").trim();
  const voterUnitVal = (document.getElementById("voter-unit")?.value || "").trim();
  const isIdentityReady = isVipMode ? voterNameVal.length > 0 : (voterNameVal.length > 0 && voterUnitVal.length > 0);
  const myUsedVotes = countMyVotesInState(voterNameVal, voterUnitVal, isVipMode);
  const localVotedId = localStorage.getItem(APP_CONFIG.STORAGE_KEY_VOTED) || (myCloudVote && myCloudVote.candidateId) || "";
  const remainingVotes = isVipMode
    ? Math.max(0, maxVotes - myUsedVotes)
    : (myUsedVotes > 0 ? 0 : (localVotedId ? 0 : 1));

  if (badge) {
    if (isClosed) { badge.className = "vote-status-badge closed-lock"; badge.innerText = "🔒 Voting Ditutup Panitia"; }
    else if (remainingVotes <= 0) { badge.className = "vote-status-badge locked"; badge.innerText = "✅ Hak Suara Sudah Terpakai!"; }
    else if (!isIdentityReady) { badge.className = "vote-status-badge locked"; badge.innerText = isVipMode ? "⚠️ Isi Nama Lengkap Dulu" : "⚠️ Isi Nama & Unit Kerja Dulu"; }
    else { badge.className = "vote-status-badge"; badge.innerText = isVipMode ? `✅ Hak Suara VIP: Tersedia (${remainingVotes}x)` : `✅ Hak Suara: Tersedia (${remainingVotes}x)`; }
  }

  const candidates = Array.isArray(appState.candidates) ? appState.candidates : [];
  const totalVotes = candidates.reduce((acc, item) => acc + (Number(item.votes) || 0), 0);

  candidates.forEach(c => {
    const v = Number(c.votes) || 0;
    const pct = totalVotes > 0 ? Math.round((v / totalVotes) * 100) : 0;
    const isRevealed = isAdminUnlocked && revealedSecretCards.has(c.id);
    const isMyPick = localVotedId === c.id;

    document.getElementById("video-card-" + c.id)?.classList.toggle("voted-card", isMyPick);
    const voteEl = document.getElementById("card-votes-" + c.id);
    const eyeEl = document.getElementById("card-eye-" + c.id);
    const barLabelEl = document.getElementById("card-bar-label-" + c.id);
    const barPctEl = document.getElementById("card-bar-pct-" + c.id);
    const barFillEl = document.getElementById("card-bar-fill-" + c.id);
    const btnEl = document.getElementById("card-btn-" + c.id);

    if (voteEl) voteEl.innerText = isRevealed ? `🔥 ${v} Suara` : `🔥 *** Suara`;
    if (eyeEl) { eyeEl.innerText = isRevealed ? "🙈" : "👁️"; eyeEl.classList.toggle("revealed", isRevealed); }
    if (barLabelEl) barLabelEl.innerText = isRevealed ? `Perolehan: ${v} dari ${totalVotes} Suara` : `Perolehan Suara (Klik 👁️ untuk intip)`;
    if (barPctEl) barPctEl.innerText = isRevealed ? `${pct}%` : "***";
    if (barFillEl) { barFillEl.classList.toggle("secret-masked", !isRevealed); barFillEl.style.width = isRevealed ? `${pct}%` : "100%"; }

    if (btnEl) {
      if (isClosed) { btnEl.className = "btn-shimmer btn-ghost"; btnEl.disabled = true; btnEl.innerText = "🔒 Voting Ditutup"; }
      else if (remainingVotes <= 0) {
        btnEl.className = isMyPick ? "btn-shimmer btn-gold" : "btn-shimmer btn-ghost";
        btnEl.disabled = true;
        btnEl.innerText = isMyPick ? "⭐ Pilihan Kamu" : "Terkunci";
      } else if (!isIdentityReady) {
        btnEl.className = "btn-shimmer btn-ghost";
        btnEl.disabled = true;
        btnEl.innerText = isVipMode ? "🔒 Isi Nama Dulu" : "🔒 Isi Nama & Unit Dulu";
      } else {
        btnEl.className = "btn-shimmer btn-primary";
        btnEl.disabled = false;
        btnEl.innerText = "🗳️ Vote Video Ini";
      }
    }
  });
}

async function castVote(candidateId) {
  if (appState.status === "CLOSED") { alert("Maaf, sesi voting sudah ditutup oleh panitia."); return; }
  const isVipMode = appState.voterMode !== "PARTICIPANT_WITH_UNIT";
  const name = document.getElementById("voter-name").value.trim();
  const unit = isVipMode ? "Jajaran Atasan / VIP" : document.getElementById("voter-unit").value.trim();

  if (!name) { alert("Harap isi Nama Lengkap terlebih dahulu!"); document.getElementById("voter-name").focus(); return; }
  if (!isVipMode && !unit) { alert("Harap isi Divisi / Unit Kerja terlebih dahulu!"); document.getElementById("voter-unit").focus(); return; }

  const btn = document.getElementById("card-btn-" + candidateId);
  if (btn) { btn.disabled = true; btn.innerText = "⏳ Mengirim Suara..."; }

  const result = await submitVoteToBackend(name, unit, candidateId);
  if (!result.ok) {
    renderAll();
    if (result.reason === "CLOSED") alert("Maaf, waktu voting baru saja ditutup panitia.");
    else if (result.reason === "ALREADY_VOTED") alert(result.error || "Hak suara sudah digunakan.");
    else alert(`Gagal mengirim suara ke server:\n${result.error || result.reason}`);
    return;
  }

  if (isVipMode) {
    const key = `${getDeviceId()}|${name.toLowerCase().replace(/\s+/g, " ")}`;
    localVipVoteTracker.set(key, (Number(localVipVoteTracker.get(key)) || 0) + 1);
  }

  fireConfetti();
  spawnLiveToast(result.logMsg);
  renderAll();
}

function renderQuickCount() {
  const openVoteBtn = document.getElementById("btn-open-vote-countdown");
  if (openVoteBtn) openVoteBtn.style.display = isAdminUnlocked ? "inline-flex" : "none";
  const revealBtn = document.getElementById("btn-reveal-winner");
  if (revealBtn) revealBtn.style.display = isAdminUnlocked ? "inline-flex" : "none";
  const revealBestBtn = document.getElementById("btn-reveal-best");
  if (revealBestBtn) revealBestBtn.style.display = isAdminUnlocked ? "inline-flex" : "none";

  const canSeeCounts = Boolean(isAdminUnlocked && qcAdminRevealAll);
  const candidates = Array.isArray(appState.candidates) ? appState.candidates : [];
  const sorted = canSeeCounts
    ? [...candidates].sort((a, b) => (b.votes || 0) - (a.votes || 0))
    : [...candidates];
  const totalVotes = sorted.reduce((acc, item) => acc + (Number(item.votes) || 0), 0);

  const totalEl = document.getElementById("qc-total-votes");
  if (totalEl) totalEl.innerText = totalVotes;

  const list = document.getElementById("leaderboard-list");
  if (!list) return;
  if (sorted.length === 0) {
    list.innerHTML = `<div class="admin-card" style="text-align:center;padding:28px;color:#94a3b8;">Belum ada data video yang dimuat dari server.</div>`;
    return;
  }

  const adminToolbar = isAdminUnlocked
    ? `<div style="display:flex;justify-content:flex-end;margin-bottom:4px;"><button type="button" class="btn-shimmer btn-gold" onclick="qcAdminRevealAll=!qcAdminRevealAll;renderQuickCount();">${qcAdminRevealAll ? "🙈 Sensor Polling Kembali" : "👁️ Intip / Show Polling Admin"}</button></div>`
    : "";

  list.innerHTML = adminToolbar + sorted.map((c, idx) => {
    const v = Number(c.votes) || 0;
    const pct = totalVotes > 0 ? Math.round((v / totalVotes) * 100) : 0;
    const medal = canSeeCounts
      ? (idx === 0 && v > 0 ? "🥇" : idx === 1 && v > 0 ? "🥈" : idx === 2 && v > 0 ? "🥉" : `#${idx + 1}`)
      : `#${idx + 1}`;
    return `
      <div class="lb-row ${canSeeCounts && idx === 0 && v > 0 ? "rank-1" : ""}">
        <div class="lb-top">
          <div class="lb-rank-info">
            <div class="rank-badge">${medal}</div>
            <div><div class="lb-title">${escapeHtml(c.title)}</div><div class="lb-sub">🏢 ${escapeHtml(c.team)}</div></div>
          </div>
          <div class="lb-score"><strong>${canSeeCounts ? `${v} Suara` : "*** Suara"}</strong><span>${canSeeCounts ? `${pct}%` : "***"}</span></div>
        </div>
        <div class="bar-track"><div class="bar-fill" style="width:${canSeeCounts ? `${pct}%` : "0%"};"></div></div>
      </div>
    `;
  }).join("");
}

async function handleSimulateVote() {
  if (!isAdminUnlocked) return;
  const b1 = document.getElementById("btn-sim-vote"), b2 = document.getElementById("audit-btn-sim");
  if (b1) b1.disabled = true;
  if (b2) { b2.disabled = true; b2.innerText = "⏳ Simulasi..."; }
  const res = await simulateVoteInBackend();
  if (b1) b1.disabled = false;
  if (b2) { b2.disabled = false; b2.innerText = "⚡ Tes Simulasi"; }
  if (!res.ok) { showAdminError(res.error); return; }
  spawnLiveToast(res.logMsg);
  renderAll();
}

function openQrModal() {
  const finalUrl = window.location.origin + window.location.pathname;
  document.getElementById("qr-code-container").innerHTML = QrSvgEngine.renderSvg(finalUrl, 230);
  document.getElementById("qr-url-text").innerText = finalUrl;
  document.getElementById("qr-modal").style.display = "flex";
}
function closeQrModal() { document.getElementById("qr-modal").style.display = "none"; }
function toggleFullscreen() { if (!document.fullscreenElement) document.documentElement.requestFullscreen().catch(() => {}); else document.exitFullscreen().catch(() => {}); }

function clearAllRevealTimers() {
  if (activeRevealTimer) { clearInterval(activeRevealTimer); activeRevealTimer = null; }
  if (openVoteTimer) { clearInterval(openVoteTimer); openVoteTimer = null; }
  if (bestRevealTimer) { clearInterval(bestRevealTimer); bestRevealTimer = null; }
}

function closeRevealModal() {
  clearAllRevealTimers();
  const modal = document.getElementById("reveal-modal");
  if (modal) modal.style.display = "none";
}

function closeVoteOpenModal(goToVoteView) {
  closeRevealModal();
  if (goToVoteView) switchView("vote");
}

function retriggerCountdownPop(el) {
  if (!el) return;
  el.classList.remove("vote-open-pop");
  void el.offsetWidth;
  el.classList.add("vote-open-pop");
}

function renderVoteOpenCelebration(stage, isParticipant) {
  const isVipMode = appState.voterMode !== "PARTICIPANT_WITH_UNIT";
  const sessionLabel = isVipMode ? "👔 Sesi Voting (VIP)" : "👥 Sesi Partisipan / Karyawan";
  fireConfetti();
  stage.innerHTML = `
    <div class="retro-tag modal-tag">Year-End Celebration 2026</div>
    <div class="vote-open-card">
      <div class="vote-open-icon">🚀</div>
      <h2 class="vote-open-title">VOTING RESMI DIBUKA!</h2>
      <p class="vote-open-sub">Silakan berikan pilihan video kreatif terbaik Anda sekarang.</p>
      <div class="vote-open-session-pill">${sessionLabel}</div>
    </div>
    <button type="button" class="btn-shimmer btn-primary full-width" onclick="closeVoteOpenModal(${isParticipant ? "true" : "false"})">
      ${isParticipant ? "🗳️ Mulai Vote Sekarang" : "Tutup Layar Pembukaan"}
    </button>
  `;
}

function startVotingOpenCountdown() {
  if (!isAdminUnlocked) return;
  clearAllRevealTimers();

  const modal = document.getElementById("reveal-modal");
  const stage = document.getElementById("reveal-stage");
  const shouldOpenServer = appState.status === "CLOSED";
  const isVipMode = appState.voterMode !== "PARTICIPANT_WITH_UNIT";
  const sessionText = isVipMode ? "Sesi Voting (VIP)" : "Sesi Partisipan / Karyawan";

  modal.style.display = "flex";
  let count = 5;
  stage.innerHTML = `
    <div class="retro-tag modal-tag">Opening Voting Session</div>
    <h3 class="modal-heading">Mempersiapkan ${sessionText}...</h3>
    <div class="countdown-big vote-open-pop" id="cd-num-open">${count}</div>
  `;

  openVoteTimer = setInterval(async () => {
    count--;
    const cdEl = document.getElementById("cd-num-open");
    if (count > 0) {
      if (cdEl) {
        cdEl.innerText = count;
        retriggerCountdownPop(cdEl);
      }
      return;
    }

    clearInterval(openVoteTimer);
    openVoteTimer = null;

    if (shouldOpenServer) {
      isOpeningVoteOnServer = true;
      const res = await toggleVotingOnServer();
      isOpeningVoteOnServer = false;
      if (!res.ok) {
        modal.style.display = "none";
        showAdminError(res.error || res.reason);
        return;
      }
      lastKnownVotingStatus = appState.status;
      renderAll();
      spawnLiveToast("🟢 Sesi Voting RESMI DIBUKA!");
    }

    renderVoteOpenCelebration(stage, false);
  }, 950);
}

function showParticipantVoteOpenAnimation() {
  clearAllRevealTimers();
  const modal = document.getElementById("reveal-modal");
  const stage = document.getElementById("reveal-stage");
  if (!modal || !stage) return;

  modal.style.display = "flex";
  let count = 3;
  stage.innerHTML = `
    <div class="retro-tag modal-tag">Sesi Dimulai</div>
    <h3 class="modal-heading">Voting Dibuka Dalam...</h3>
    <div class="countdown-big vote-open-pop" id="cd-num-open">${count}</div>
  `;

  openVoteTimer = setInterval(() => {
    count--;
    const cdEl = document.getElementById("cd-num-open");
    if (count > 0) {
      if (cdEl) {
        cdEl.innerText = count;
        retriggerCountdownPop(cdEl);
      }
    } else {
      clearInterval(openVoteTimer);
      openVoteTimer = null;
      renderVoteOpenCelebration(stage, true);
    }
  }, 750);
}

function startWinnerReveal() {
  if (!isAdminUnlocked) return;
  const candidates = Array.isArray(appState.candidates) ? appState.candidates : [];
  const totalVotes = candidates.reduce((acc, item) => acc + (Number(item.votes) || 0), 0);
  if (totalVotes <= 0) { alert("Belum ada suara yang masuk (Total: 0 Suara)!"); return; }
  clearAllRevealTimers();

  const modal = document.getElementById("reveal-modal"), stage = document.getElementById("reveal-stage");
  modal.style.display = "flex";
  let count = 5;
  stage.innerHTML = `<div class="retro-tag modal-tag">Grand Finale Reveal</div><h3 class="modal-heading">Menghitung Hasil Akhir...</h3><div class="countdown-big vote-open-pop" id="cd-num">${count}</div>`;
  activeRevealTimer = setInterval(() => {
    count--;
    if (count > 0) {
      const cdEl = document.getElementById("cd-num");
      if (cdEl) {
        cdEl.innerText = count;
        retriggerCountdownPop(cdEl);
      }
    } else {
      clearInterval(activeRevealTimer);
      activeRevealTimer = null;
      fireConfetti();
      const sorted = [...candidates].sort((a, b) => (Number(b.votes) || 0) - (Number(a.votes) || 0));
      const top3 = sorted.slice(0, 3);
      const lowestInTop3 = top3[top3.length - 1];
      const hasDraw = hasAnyDrawCandidate();
      const labels = ["🥇 JUARA 1", "🥈 JUARA 2", "🥉 JUARA 3"];

      stage.innerHTML = `
        <div class="retro-tag modal-tag">BCA Serang Year-End Awards 2026</div>
        <h2 style="font-size:24px;font-weight:900;color:var(--bca-gold);margin-bottom:8px;">🏆 PEMENANG JUARA 1, 2 &amp; 3!</h2>
        ${hasDraw ? `<div class="best-tie-alert">⚖️ Terdeteksi perolehan draw — suara terendah otomatis di posisi Juara 3 (${escapeHtml(lowestInTop3 ? lowestInTop3.title : "-")}), sedangkan kandidat draw diputuskan lewat vote ulang.</div>` : ""}
        <div class="podium-list">${top3.map((w, i) => {
          const isLowest = lowestInTop3 && w.id === lowestInTop3.id && top3.length === 3;
          const rankNote = isLowest && hasDraw ? "🥉 JUARA 3 (Suara Terendah — Sudah Terpetakan)" : labels[i];
          return `<div class="podium-item ${i === 0 ? "champion" : ""}"><div style="flex:1;"><div style="font-size:11px;font-weight:900;color:var(--neon-cyan);">${rankNote}</div><div style="font-size:15px;font-weight:800;color:#fff;">${escapeHtml(w.title)}</div><div style="font-size:12px;color:#94a3b8;">${escapeHtml(w.team)}</div></div><div style="font-size:18px;font-weight:900;color:var(--bca-gold);">${w.votes || 0} Suara</div></div>`;
        }).join("")}</div>
        <button type="button" class="btn-shimmer btn-primary full-width" onclick="closeRevealModal()">Tutup Panggung Pemenang</button>
      `;
    }
  }, 950);
}

function startBestVideoReveal() {
  if (!isAdminUnlocked) return;
  const candidates = Array.isArray(appState.candidates) ? appState.candidates : [];
  const totalVotes = candidates.reduce((acc, item) => acc + (Number(item.votes) || 0), 0);
  if (totalVotes <= 0) { alert("Belum ada suara yang masuk (Total: 0 Suara)!"); return; }
  clearAllRevealTimers();

  const modal = document.getElementById("reveal-modal"), stage = document.getElementById("reveal-stage");
  modal.style.display = "flex";
  let count = 5;
  stage.innerHTML = `<div class="retro-tag modal-tag">Best Video Award 2026</div><h3 class="modal-heading">Menentukan 1 Best Video...</h3><div class="countdown-big vote-open-pop" id="cd-num-best">${count}</div>`;

  bestRevealTimer = setInterval(() => {
    count--;
    const cdEl = document.getElementById("cd-num-best");
    if (count > 0) {
      if (cdEl) {
        cdEl.innerText = count;
        retriggerCountdownPop(cdEl);
      }
    } else {
      clearInterval(bestRevealTimer);
      bestRevealTimer = null;
      fireConfetti();
      const sorted = [...candidates].sort((a, b) => (Number(b.votes) || 0) - (Number(a.votes) || 0));
      const best = sorted[0];
      const topScore = Number(best.votes) || 0;
      const pct = totalVotes > 0 ? Math.round((topScore / totalVotes) * 100) : 0;
      const tiedTop = sorted.filter(c => (Number(c.votes) || 0) === topScore);
      const isTopTied = tiedTop.length >= 2;
      const tiedNames = tiedTop.map(c => escapeHtml(c.title)).join(", ");

      stage.innerHTML = `
        <div class="retro-tag modal-tag">BCA Serang Year-End Awards 2026</div>
        <h2 style="font-size:24px;font-weight:900;color:var(--bca-gold);margin-bottom:10px;">👑 BEST VIDEO 2026!</h2>
        ${isTopTied ? `<div class="best-tie-alert">⚖️ Terdeteksi draw di posisi #1 (${tiedTop.length} video sama-sama ${topScore} suara: ${tiedNames}). Lakukan Vote Ulang Draw di menu Admin untuk menentukan 1 pemenang tunggal.</div>` : ""}
        <div class="best-video-spotlight">
          <div class="best-crown-badge">${isTopTied ? "🏆 PERINGKAT TERATAS (MASIH DRAW)" : "🏆 PEMENANG BEST VIDEO"}</div>
          <div class="best-video-title">${escapeHtml(best.title)}</div>
          <div class="best-video-team">🏢 ${escapeHtml(best.team)}</div>
          <div class="best-video-score">${topScore} Suara <span>(${pct}%)</span></div>
        </div>
        <button type="button" class="btn-shimmer btn-primary full-width" onclick="closeRevealModal()">Tutup Panggung Pemenang</button>
      `;
    }
  }, 950);
}

function hasAnyDrawCandidate() {
  const list = Array.isArray(appState.candidates) ? appState.candidates : [];
  if (list.length < 2) return false;
  const freq = new Map();
  list.forEach(c => {
    const v = Number(c.votes) || 0;
    freq.set(v, (freq.get(v) || 0) + 1);
  });
  return [...freq.values()].some(cnt => cnt >= 2);
}

function findDrawCandidates() {
  const list = Array.isArray(appState.candidates) ? appState.candidates : [];
  if (list.length < 2) return [];
  const counts = new Map();
  list.forEach(c => {
    const v = Number(c.votes) || 0;
    if (!counts.has(v)) counts.set(v, []);
    counts.get(v).push(c);
  });
  const sortedScores = [...counts.keys()].sort((a, b) => b - a);
  for (const sc of sortedScores) {
    const group = counts.get(sc);
    if (group && group.length >= 2) return group;
  }
  return [];
}

function renderAdminAccessControls() {
  const badge = document.getElementById("admin-active-mode-badge");
  const row = document.getElementById("switch-row-voting");
  const titleEl = document.getElementById("switch-voting-title");
  const descEl = document.getElementById("switch-voting-desc");
  const rockerBtn = document.getElementById("btn-toggle-voting-main");
  const btnVip = document.getElementById("btn-mode-vip");
  const btnPart = document.getElementById("btn-mode-participant");
  const pillVip = document.getElementById("pill-mode-vip");
  const pillPart = document.getElementById("pill-mode-participant");
  if (!badge || !rockerBtn || !btnVip || !btnPart) return;

  const isClosed = appState.status === "CLOSED";
  const isVipMode = appState.voterMode !== "PARTICIPANT_WITH_UNIT";

  if (row) row.classList.toggle("is-closed", isClosed);
  rockerBtn.classList.toggle("is-off", isClosed);
  rockerBtn.classList.toggle("is-on", !isClosed);
  if (titleEl) titleEl.innerText = isClosed ? "🔴 Status Voting: SEDANG DITUTUP" : "🟢 Status Voting: SEDANG DIBUKA";
  if (descEl) descEl.innerText = isClosed ? "Klik saklar di kanan untuk MEMBUKA kembali bilik voting peserta." : "Klik saklar di kanan untuk MENUTUP seluruh bilik voting peserta.";

  btnVip.classList.toggle("active-mode", isVipMode);
  btnPart.classList.toggle("active-mode", !isVipMode);
  if (pillVip) pillVip.innerText = isVipMode ? "ON • AKTIF" : "OFF";
  if (pillPart) pillPart.innerText = !isVipMode ? "ON • AKTIF" : "OFF";

  badge.className = isClosed ? "access-live-badge is-closed" : "access-live-badge";
  badge.innerText = `${isClosed ? "🔴 DITUTUP" : "🟢 DIBUKA"} • ${isVipMode ? "SESI VOTING (VIP)" : "SESI PARTISIPAN"}`;

  const viewBtn = document.getElementById("btn-toggle-view-access");
  if (viewBtn) {
    viewBtn.innerText = appState.viewClosed
      ? "🚫 Tutup Akses View: AKTIF (Klik Nonaktifkan)"
      : "🚫 Tutup Akses View: NONAKTIF (Klik Aktifkan)";
  }

  const hideBtn = document.getElementById("btn-toggle-hide-videos");
  if (hideBtn) hideBtn.innerText = appState.videosHidden ? "👁️ Show Semua Video (Saat Ini Hide)" : "🙈 Hide Semua Video (Sebelum Mulai)";

  const drawGroup = findDrawCandidates();
  const selA = document.getElementById("tie-cand-a");
  const selB = document.getElementById("tie-cand-b");
  const cands = Array.isArray(appState.candidates) ? appState.candidates : [];
  if (selA && selB) {
    const prevA = selA.value || (appState.tieCandidateIds[0] || (drawGroup[0] && drawGroup[0].id) || "");
    const prevB = selB.value || (appState.tieCandidateIds[1] || (drawGroup[1] && drawGroup[1].id) || "");
    const opts = cands.map((c, i) => `<option value="${escapeHtml(c.id)}">#0${i + 1} ${escapeHtml(c.title)} (${Number(c.votes) || 0} suara)</option>`).join("");
    selA.innerHTML = opts;
    selB.innerHTML = opts;
    if (prevA) selA.value = prevA;
    if (prevB) selB.value = prevB;
  }
  const tieStatus = document.getElementById("tie-revote-status");
  if (tieStatus) {
    if (appState.tieRevoteActive) {
      tieStatus.innerText = `⚖️ Mode Draw Aktif (${appState.tieCandidateIds.length} video draw dibuka untuk vote ulang)`;
    } else if (drawGroup.length >= 2) {
      tieStatus.innerText = `⚡ Draw Terdeteksi: ${drawGroup.length} video sama-sama ${drawGroup[0].votes || 0} suara`;
    } else {
      tieStatus.innerText = "Mode Draw Nonaktif";
    }
  }
}

async function handleToggleVoting() {
  if (!isAdminUnlocked) return;
  if (appState.status === "CLOSED") {
    startVotingOpenCountdown();
    return;
  }
  const rockerBtn = document.getElementById("btn-toggle-voting-main");
  if (rockerBtn) rockerBtn.disabled = true;
  const res = await toggleVotingOnServer();
  if (rockerBtn) rockerBtn.disabled = false;
  if (res.ok) {
    lastKnownVotingStatus = appState.status;
    renderAll();
    spawnLiveToast("🔒 Saklar Voting: DITUTUP.");
  } else {
    showAdminError(res.error || res.reason);
  }
}

async function handleSetVoterMode(voterMode) {
  if (!isAdminUnlocked) return;
  const res = await setVoterModeOnServer(voterMode);
  if (res.ok) {
    renderAll();
    spawnLiveToast(voterMode === "VIP_NO_UNIT" ? "👔 Saklar Sesi Aktif: Sesi Voting (VIP)." : "👥 Saklar Sesi Aktif: Partisipan / Karyawan.");
  } else {
    showAdminError(res.error || res.reason);
  }
}

async function handleToggleViewAccess() {
  if (!isAdminUnlocked) return;
  const res = await toggleViewAccessOnServer();
  if (res.ok) {
    lastRenderedCandidateSig = "";
    renderAll();
    spawnLiveToast(appState.viewClosed ? "🚫 Tutup Akses View DIAKTIFKAN." : "✅ Tutup Akses View DINONAKTIFKAN.");
  } else {
    showAdminError(res.error || res.reason);
  }
}

async function handleToggleVideosHidden() {
  if (!isAdminUnlocked) return;
  const res = await toggleVideosHiddenOnServer();
  if (res.ok) {
    lastRenderedCandidateSig = "";
    renderAll();
  } else {
    showAdminError(res.error || res.reason);
  }
}

async function handleActivateTieRevote() {
  if (!isAdminUnlocked) return;
  const drawGroup = findDrawCandidates();
  if (drawGroup.length < 2) {
    alert("Belum ada nilai draw! Pastikan ada minimal 2 video dengan perolehan suara yang sama untuk vote ulang draw.");
    return;
  }
  const ids = drawGroup.map(c => c.id);
  const res = await setTieRevoteOnServer(true, ids);
  if (res.ok) {
    lastRenderedCandidateSig = "";
    renderAll();
    spawnLiveToast(`⚖️ Draw terdeteksi! Vote ulang dibuka untuk ${ids.length} video dengan nilai sama.`);
  } else {
    showAdminError(res.error || res.reason);
  }
}

async function handleClearTieRevote() {
  if (!isAdminUnlocked) return;
  const res = await setTieRevoteOnServer(false, []);
  if (res.ok) {
    lastRenderedCandidateSig = "";
    renderAll();
    spawnLiveToast("Mode draw dimatikan.");
  } else {
    showAdminError(res.error || res.reason);
  }
}

function activateUnlockedAdminUi() {
  isAdminUnlocked = true;
  const navAdmin = document.getElementById("nav-admin");
  if (navAdmin) navAdmin.style.display = "inline-block";
  document.getElementById("admin-login-box").style.display = "none";
  document.getElementById("admin-dashboard").style.display = "block";
  const openVoteBtn = document.getElementById("btn-open-vote-countdown");
  if (openVoteBtn) openVoteBtn.style.display = "inline-flex";
  document.getElementById("btn-sim-vote").style.display = "inline-flex";
  document.getElementById("btn-reveal-winner").style.display = "inline-flex";
  const bestBtn = document.getElementById("btn-reveal-best");
  if (bestBtn) bestBtn.style.display = "inline-flex";
}

async function verifyAdminPin() {
  const val = document.getElementById("admin-pin-input").value.trim();
  const errBox = document.getElementById("admin-login-error");
  const btn = document.getElementById("btn-admin-login");
  if (errBox) errBox.style.display = "none";
  if (!val) {
    if (errBox) { errBox.style.display = "block"; errBox.innerText = "Masukkan PIN rahasia panitia terlebih dahulu."; }
    return;
  }

  if (btn) { btn.disabled = true; btn.innerText = "⏳ Memeriksa PIN..."; }
  const res = await verifyPinOnServer(val);
  if (btn) { btn.disabled = false; btn.innerText = "Buka Dashboard Admin"; }

  if (res.ok) {
    document.getElementById("admin-pin-input").value = "";
    activateUnlockedAdminUi();
    const ok = await pullFromCloud();
    lastKnownVotingStatus = ok ? appState.status : lastKnownVotingStatus;
    updateSyncLabels(ok);
    renderAll();
  } else {
    let msg = "PIN salah! Pastikan sesuai ADMIN_PIN di Vercel (default: 2026).";
    if (res.reason === "LOCKED_TEMP") msg = "Terlalu banyak percobaan salah! Tunggu 1 menit.";
    else if (res.reason === "API_NOT_FOUND") msg = "Endpoint /api/vote tidak ditemukan (404). Pastikan folder api/vote.js ter-deploy di Vercel.";
    else if (res.reason && res.reason.startsWith("HTTP_5")) msg = `Server Error (${res.detail}). Periksa file api/vote.js di Vercel.`;
    if (errBox) { errBox.style.display = "block"; errBox.innerText = msg; }
  }
}

function lockAdminSession() {
  clearAllRevealTimers();
  isAdminUnlocked = false;
  qcAdminRevealAll = false;
  revealedSecretCards.clear();
  lastRenderedCandidateSig = "";
  sessionAdminPin = "";
  sessionStorage.removeItem(APP_CONFIG.SESSION_KEY_PIN);
  appState.voters = {};
  document.getElementById("admin-dashboard").style.display = "none";
  document.getElementById("admin-login-box").style.display = "block";
  const openVoteBtn = document.getElementById("btn-open-vote-countdown");
  if (openVoteBtn) openVoteBtn.style.display = "none";
  document.getElementById("btn-sim-vote").style.display = "none";
  document.getElementById("btn-reveal-winner").style.display = "none";
  const bestBtn = document.getElementById("btn-reveal-best");
  if (bestBtn) bestBtn.style.display = "none";
  document.getElementById("nav-admin").style.display = "none";
  switchView("vote");
}

async function handleConnectFirebase() {
  const ok = await pullFromCloud();
  if (ok) lastKnownVotingStatus = appState.status;
  updateSyncLabels(ok);
  renderAll();
  alert(ok ? "Sinkronisasi server & database Supabase berhasil!" : `Gagal terhubung ke database:\n${lastServerError || "Periksa SUPABASE_URL & SUPABASE_SERVICE_ROLE_KEY di Vercel."}`);
}

async function handleAddCandidate() {
  const titleEl = document.getElementById("new-vid-title");
  const teamEl = document.getElementById("new-vid-team");
  const urlEl = document.getElementById("new-vid-url");
  const titleVal = (titleEl ? titleEl.value : "").trim();
  const teamVal = (teamEl ? teamEl.value : "").trim();
  const urlVal = (urlEl ? urlEl.value : "").trim();

  if (!urlVal) {
    alert("Link Video wajib diisi!");
    if (urlEl) urlEl.focus();
    return;
  }

  const finalTitle = titleVal || `Karya Video #${(appState.candidates ? appState.candidates.length : 0) + 1}`;
  const finalTeam = teamVal || "Tim BCA Serang";

  const res = await addCandidateOnServer(finalTitle, finalTeam, urlVal);
  if (res.ok) {
    if (titleEl) titleEl.value = "";
    if (teamEl) teamEl.value = "";
    if (urlEl) urlEl.value = "";
    lastRenderedCandidateSig = "";
    renderAll();
    spawnLiveToast(`✅ Video "${finalTitle}" berhasil ditambahkan!`);
  } else {
    showAdminError(res.error || res.reason);
  }
}

async function handleDeleteCandidate(id) {
  if (!confirm("Hapus video peserta ini dari daftar lomba?")) return;
  const res = await deleteCandidateOnServer(id);
  if (res.ok) { lastRenderedCandidateSig = ""; renderAll(); }
  else showAdminError(res.error || res.reason);
}

function renderAdminCandidates() {
  const box = document.getElementById("admin-candidate-list");
  if (!box) return;
  box.innerHTML = (appState.candidates || []).map((c, i) => `
    <div class="admin-item-row">
      <div><strong style="color:#fff;">#${i + 1} ${escapeHtml(c.title)}</strong><div style="font-size:12px;color:#94a3b8;">${escapeHtml(c.team)} • <span style="color:var(--neon-cyan);">${c.votes || 0} Suara</span></div></div>
      <button type="button" class="btn-shimmer btn-pink btn-delete-sm" onclick="handleDeleteCandidate('${c.id}')">Hapus</button>
    </div>
  `).join("");
}

async function handleResetVotes() {
  if (!confirm("Bersihkan semua suara uji coba menjadi 0 dan hapus riwayat pemilih?")) return;
  const res = await resetVotesOnServer();
  if (res.ok) {
    renderAll();
    alert("Seluruh suara dan riwayat pemilih berhasil dibersihkan ke 0!");
  } else {
    showAdminError(res.error || res.reason);
  }
}

function exportCsv() {
  const rows = [["Peringkat", "Judul Video", "Tim / Divisi", "Jumlah Suara"]];
  [...appState.candidates].sort((a, b) => (b.votes || 0) - (a.votes || 0)).forEach((c, idx) => {
    rows.push([idx + 1, `"${c.title.replace(/"/g, '""')}"`, `"${c.team.replace(/"/g, '""')}"`, c.votes || 0]);
  });
  const link = document.createElement("a");
  link.setAttribute("href", encodeURI("data:text/csv;charset=utf-8," + rows.map(e => e.join(",")).join("\n")));
  link.setAttribute("download", "Hasil_Voting_Video_BCA_2026.csv");
  document.body.appendChild(link);
  link.click();
  link.remove();
}

function fireConfetti() {
  const canvas = document.getElementById("confetti-canvas"), ctx = canvas.getContext("2d");
  canvas.width = window.innerWidth; canvas.height = window.innerHeight;
  const palette = ["#00f0ff", "#ff2a85", "#f5b841", "#005baa", "#22c55e"];
  const particles = Array.from({ length: 80 }, () => ({ x: Math.random() * canvas.width, y: Math.random() * canvas.height - canvas.height, w: Math.random() * 10 + 5, h: Math.random() * 6 + 4, color: palette[Math.floor(Math.random() * palette.length)], vy: Math.random() * 4 + 2.5, vx: (Math.random() - 0.5) * 3, rot: Math.random() * 360 }));
  let frame = 0;
  function tick() {
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    particles.forEach(p => { p.y += p.vy; p.x += p.vx; p.rot += 5; ctx.save(); ctx.translate(p.x, p.y); ctx.rotate((p.rot * Math.PI) / 180); ctx.fillStyle = p.color; ctx.fillRect(-p.w / 2, -p.h / 2, p.w, p.h); ctx.restore(); });
    if (++frame < 110) requestAnimationFrame(tick);
    else ctx.clearRect(0, 0, canvas.width, canvas.height);
  }
  tick();
}

async function bootstrapApp() {
  loadVoterProfile();
  setupSecretAdminTrigger();
  initCookieHelpNotice();
  try {
    const localRaw = localStorage.getItem(APP_CONFIG.STORAGE_KEY_STATE);
    if (localRaw) {
      const parsed = JSON.parse(localRaw);
      if (parsed && Array.isArray(parsed.candidates)) appState = { ...appState, ...parsed };
    }
  } catch (e) {}

  if (sessionAdminPin) {
    const valid = await verifyPinOnServer(sessionAdminPin);
    if (valid.ok) activateUnlockedAdminUi();
    else { sessionAdminPin = ""; sessionStorage.removeItem(APP_CONFIG.SESSION_KEY_PIN); }
  }

  renderAll();
  const connected = await pullFromCloud();
  lastKnownVotingStatus = connected ? appState.status : null;
  updateSyncLabels(connected);
  renderAll();

  setInterval(async () => {
    const updated = await pullFromCloud();
    updateSyncLabels(updated);
    if (updated) {
      const prevStatus = lastKnownVotingStatus;
      const nextStatus = appState.status;
      if (prevStatus === "CLOSED" && nextStatus === "OPEN") {
        if (!isOpeningVoteOnServer && !openVoteTimer && !bestRevealTimer && !activeRevealTimer) {
          showParticipantVoteOpenAnimation();
        }
      }
      lastKnownVotingStatus = nextStatus;

      checkNewLiveToast();
      renderVotingCardsStructure();
      syncVotingCardsState();
      renderQuickCount();
      if (isAdminUnlocked) {
        renderAdminAccessControls();
        renderAdminCandidates();
        if (typeof renderAuditLogTable === "function") renderAuditLogTable();
      }
    }
  }, 2500);
}

window.addEventListener("DOMContentLoaded", bootstrapApp);
