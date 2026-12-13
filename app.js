/* ============================================================================
   FRONTEND UI, QR SVG ENGINE & INTERACTION MODULE — BCA Celebration 2026
   ============================================================================ */

let isAdminUnlocked = false;
let logoTapCount = 0;
let logoTapTimer = null;

function escapeHtml(str) {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function maskTrailingClueUi(str) {
  const clean = String(str || "").trim();
  if (!clean) return "***";
  if (clean.length === 1) return "*";
  if (clean.length === 2) return "*" + clean.slice(-1);
  return "*".repeat(clean.length - 2) + clean.slice(-2);
}

/* Built-in Zero-Dependency QR Code SVG Generator (ISO/IEC 18004 Byte Mode, EC-L) */
const QrSvgEngine = (() => {
  const GF_EXP = new Uint8Array(512);
  const GF_LOG = new Uint8Array(256);
  let x = 1;
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) GF_EXP[i] = GF_EXP[i - 255];

  function gfMul(a, b) {
    return a === 0 || b === 0 ? 0 : GF_EXP[GF_LOG[a] + GF_LOG[b]];
  }

  function rsGeneratorPoly(ecCount) {
    let poly = [1];
    for (let i = 0; i < ecCount; i++) {
      const next = new Array(poly.length + 1).fill(0);
      const factor = GF_EXP[i];
      for (let j = 0; j < poly.length; j++) {
        next[j] ^= poly[j];
        next[j + 1] ^= gfMul(poly[j], factor);
      }
      poly = next;
    }
    return poly;
  }

  function rsRemainder(dataBytes, ecCount) {
    const gen = rsGeneratorPoly(ecCount);
    const res = new Uint8Array(dataBytes.length + ecCount);
    res.set(dataBytes);
    for (let i = 0; i < dataBytes.length; i++) {
      const coef = res[i];
      if (coef !== 0) {
        for (let j = 0; j < gen.length; j++) {
          res[i + j] ^= gfMul(gen[j], coef);
        }
      }
    }
    return res.slice(dataBytes.length);
  }

  const VERSIONS = [
    null,
    { size: 21, dataCw: 19, ecCw: 7, align: [] },
    { size: 25, dataCw: 34, ecCw: 10, align: [6, 18] },
    { size: 29, dataCw: 55, ecCw: 15, align: [6, 22] },
    { size: 33, dataCw: 80, ecCw: 20, align: [6, 26] },
    { size: 37, dataCw: 108, ecCw: 26, align: [6, 30] }
  ];

  function renderSvg(text, pxSize = 230) {
    const bytes = new TextEncoder().encode(text);
    let ver = 1;
    while (ver < VERSIONS.length && bytes.length > VERSIONS[ver].dataCw - 2) ver++;
    if (ver >= VERSIONS.length) ver = VERSIONS.length - 1;

    const cfg = VERSIONS[ver];
    const size = cfg.size;
    const maxBytes = Math.min(bytes.length, cfg.dataCw - 2);

    const bits = [];
    const pushBits = (val, len) => {
      for (let i = len - 1; i >= 0; i--) bits.push((val >>> i) & 1);
    };

    pushBits(0b0100, 4);
    pushBits(maxBytes, 8);
    for (let i = 0; i < maxBytes; i++) pushBits(bytes[i], 8);
    pushBits(0, Math.min(4, cfg.dataCw * 8 - bits.length));
    while (bits.length % 8 !== 0) bits.push(0);

    const dataCw = new Uint8Array(cfg.dataCw);
    for (let i = 0; i < bits.length / 8; i++) {
      let b = 0;
      for (let j = 0; j < 8; j++) b = (b << 1) | bits[i * 8 + j];
      dataCw[i] = b;
    }
    const pads = [0xec, 0x11];
    for (let i = bits.length / 8, p = 0; i < cfg.dataCw; i++, p++) {
      dataCw[i] = pads[p % 2];
    }

    const ecCw = rsRemainder(dataCw, cfg.ecCw);
    const fullCw = new Uint8Array(cfg.dataCw + cfg.ecCw);
    fullCw.set(dataCw);
    fullCw.set(ecCw, cfg.dataCw);

    const modules = Array.from({ length: size }, () => new Int8Array(size));
    const isFunc = Array.from({ length: size }, () => new Uint8Array(size));

    const setFunc = (r, c, dark) => {
      if (r >= 0 && r < size && c >= 0 && c < size) {
        modules[r][c] = dark ? 1 : 0;
        isFunc[r][c] = 1;
      }
    };

    const drawFinder = (top, left) => {
      for (let r = -1; r <= 7; r++) {
        for (let c = -1; c <= 7; c++) {
          const inOuter = r >= 0 && r <= 6 && c >= 0 && c <= 6;
          const inInner = r >= 2 && r <= 4 && c >= 2 && c <= 4;
          const onBorder = r === 0 || r === 6 || c === 0 || c === 6;
          setFunc(top + r, left + c, inOuter && (inInner || onBorder));
        }
      }
    };

    drawFinder(0, 0);
    drawFinder(0, size - 7);
    drawFinder(size - 7, 0);

    if (cfg.align.length > 0) {
      const c = cfg.align[1];
      for (let dr = -2; dr <= 2; dr++) {
        for (let dc = -2; dc <= 2; dc++) {
          const dark = Math.max(Math.abs(dr), Math.abs(dc)) !== 1;
          setFunc(c + dr, c + dc, dark);
        }
      }
    }

    for (let i = 8; i < size - 8; i++) {
      setFunc(6, i, i % 2 === 0);
      setFunc(i, 6, i % 2 === 0);
    }

    for (let i = 0; i < 9; i++) {
      if (i !== 6) {
        setFunc(8, i, 0);
        setFunc(i, 8, 0);
      }
    }
    for (let i = 0; i < 8; i++) {
      setFunc(8, size - 1 - i, 0);
      setFunc(size - 1 - i, 8, 0);
    }
    setFunc(size - 8, 8, 1);

    let bitIdx = 0;
    const totalBits = fullCw.length * 8;
    let upward = true;
    for (let right = size - 1; right >= 1; right -= 2) {
      if (right === 6) right = 5;
      for (let step = 0; step < size; step++) {
        const r = upward ? size - 1 - step : step;
        for (let dx = 0; dx < 2; dx++) {
          const c = right - dx;
          if (!isFunc[r][c]) {
            let bit = 0;
            if (bitIdx < totalBits) {
              bit = (fullCw[bitIdx >>> 3] >>> (7 - (bitIdx & 7))) & 1;
              bitIdx++;
            }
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
      if (i < 6) setFunc(8, i, bit);
      else if (i < 8) setFunc(8, i + 1, bit);
      else setFunc(8, size - 15 + i, bit);

      if (i < 8) setFunc(size - 1 - i, 8, bit);
      else if (i < 9) setFunc(15 - i, 8, bit);
      else setFunc(14 - i, 8, bit);
    }

    let rects = "";
    for (let r = 0; r < size; r++) {
      for (let c = 0; c < size; c++) {
        if (modules[r][c] === 1) {
          rects += `<rect x="${c + 2}" y="${r + 2}" width="1" height="1"/>`;
        }
      }
    }
    const vb = size + 4;
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${vb} ${vb}" width="${pxSize}" height="${pxSize}" shape-rendering="crispEdges"><rect width="${vb}" height="${vb}" fill="#ffffff"/><g fill="#04091a">${rects}</g></svg>`;
  }

  return { renderSvg };
})();

function buildEmbedMedia(rawUrl) {
  const url = String(rawUrl || "").trim();
  if (!url) {
    return '<div class="video-empty-placeholder">Video belum diisi</div>';
  }

  const ytMatch = url.match(/(?:youtube\.com\/(?:watch\?v=|shorts\/|embed\/)|youtu\.be\/)([a-zA-Z0-9_-]{11})/);
  if (ytMatch && ytMatch[1]) {
    return `<iframe src="https://www.youtube.com/embed/${ytMatch[1]}?rel=0" allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture" allowfullscreen></iframe>`;
  }

  const driveMatch = url.match(/drive\.google\.com\/file\/d\/([a-zA-Z0-9_-]+)/);
  if (driveMatch && driveMatch[1]) {
    return `<iframe src="https://drive.google.com/file/d/${driveMatch[1]}/preview" allow="autoplay"></iframe>`;
  }

  return `<video src="${escapeHtml(url)}" controls playsinline preload="metadata"></video>`;
}

function saveVoterProfile() {
  localStorage.setItem("bca_2026_vname", document.getElementById("voter-name").value);
  localStorage.setItem("bca_2026_vunit", document.getElementById("voter-unit").value);
  renderVotingCards();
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
  if (params.get("admin") === "1" || params.get("panitia") === "1") {
    revealAdminDoor();
  }

  const logo = document.getElementById("secret-logo-trigger");
  if (logo) {
    logo.addEventListener("click", () => {
      logoTapCount++;
      clearTimeout(logoTapTimer);
      if (logoTapCount >= 3) {
        logoTapCount = 0;
        revealAdminDoor();
      } else {
        logoTapTimer = setTimeout(() => {
          logoTapCount = 0;
        }, 900);
      }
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
    renderAdminCandidates();
    renderAuditLogTable();
  }
}

function checkNewLiveToast() {
  if (!appState.recentLogs || appState.recentLogs.length === 0) return;
  const latest = appState.recentLogs[0];
  if (latest && latest.id !== lastSeenLogId) {
    if (lastSeenLogId !== "") {
      spawnLiveToast(latest.text);
    }
    lastSeenLogId = latest.id;
  }
}

function sanitizeSecretToastText(rawText) {
  const str = String(rawText || "").trim();
  const legacyMatch = str.match(/^(.+?)\s*\((.+?)\)\s*memilih\s*".*"$/i);
  if (legacyMatch) {
    const mName = maskTrailingClueUi(legacyMatch[1]);
    const mUnit = maskTrailingClueUi(legacyMatch[2]);
    return `${mName} (${mUnit}) telah memberikan suara rahasia! 🤫`;
  }
  return str;
}

function spawnLiveToast(text) {
  const stack = document.getElementById("live-toast-stack");
  const item = document.createElement("div");
  const safeMsg = sanitizeSecretToastText(text);
  item.className = "live-toast";
  item.innerHTML = `⚡ <strong>LIVE VOTE:</strong> ${escapeHtml(safeMsg)}`;
  stack.prepend(item);

  setTimeout(() => {
    item.style.opacity = "0";
    item.style.transition = "opacity 0.4s ease";
    setTimeout(() => item.remove(), 400);
  }, 4200);
}

function updateRealtimeOnlineCounter(isConnected) {
  const label = document.getElementById("live-traffic-text");
  if (!label) return;
  if (isConnected) {
    const count = Math.max(1, Number(liveOnlineCount) || 1);
    label.innerText = `LIVE TRAFFIC: ${count} ONLINE`;
  } else {
    label.innerText = "LIVE TRAFFIC: OFFLINE";
  }
}

function updateSyncLabels(isConnected) {
  const qcLabel = document.getElementById("qc-sync-label");
  const adminStatus = document.getElementById("firebase-conn-status");
  updateRealtimeOnlineCounter(isConnected);

  if (isConnected) {
    qcLabel.innerHTML = "🟢 Live Cloud Sync Aktif (Server Terlindungi)";
    qcLabel.style.color = "#4ade80";
    if (adminStatus) adminStatus.innerText = "✅ Terhubung ke Secure Server (/api/vote)";
  } else {
    const errInfo = lastServerError ? ` (${escapeHtml(lastServerError)})` : "";
    qcLabel.innerHTML = `🟡 Menghubungkan ke Server...${errInfo}`;
    qcLabel.style.color = "#f5b841";
    if (adminStatus) {
      adminStatus.innerText = `⚠️ Server belum terhubung${errInfo}. Pastikan NPOINT_URL di Vercel sudah benar lalu Redeploy.`;
    }
  }
}

function renderAll() {
  renderVotingCards();
  renderQuickCount();
  if (isAdminUnlocked) {
    renderAdminCandidates();
    renderAuditLogTable();
  }
}

function renderVotingCards() {
  const grid = document.getElementById("video-grid");
  const devId = getDeviceId();
  const myVotedId =
    localStorage.getItem(APP_CONFIG.STORAGE_KEY_VOTED) ||
    (myCloudVote && myCloudVote.candidateId) ||
    (appState.voters && appState.voters[devId] && appState.voters[devId].candidateId) ||
    "";
  const badge = document.getElementById("voter-status-badge");

  const voterNameVal = (document.getElementById("voter-name")?.value || "").trim();
  const voterUnitVal = (document.getElementById("voter-unit")?.value || "").trim();
  const isIdentityReady = voterNameVal.length > 0 && voterUnitVal.length > 0;

  if (appState.status === "CLOSED") {
    badge.className = "vote-status-badge locked";
    badge.innerText = "🔒 Voting Ditutup Panitia";
  } else if (myVotedId) {
    badge.className = "vote-status-badge locked";
    badge.innerText = "✅ Suara Kamu Sudah Masuk!";
  } else if (!isIdentityReady) {
    badge.className = "vote-status-badge locked";
    badge.innerText = "⚠️ Isi Nama & Unit Kerja Dulu";
  } else {
    badge.className = "vote-status-badge";
    badge.innerText = "✅ Hak Suara: Tersedia (1x)";
  }

  if (!appState.candidates || appState.candidates.length === 0) {
    grid.innerHTML = `
      <div class="admin-card" style="grid-column: 1 / -1; text-align: center; padding: 32px;">
        <h3 style="margin-bottom: 8px;">⏳ Memuat Daftar Video Peserta...</h3>
        <p style="color: #94a3b8; font-size: 13px;">Pastikan koneksi database server aktif atau tambahkan video melalui Panel Admin.</p>
      </div>
    `;
    return;
  }

  grid.innerHTML = appState.candidates
    .map((c, idx) => {
      const isMyPick = myVotedId === c.id;
      let btnHtml = "";
      if (isMyPick) {
        btnHtml = `<button class="btn-shimmer btn-gold" disabled>⭐ Pilihan Kamu</button>`;
      } else if (myVotedId || appState.status === "CLOSED") {
        btnHtml = `<button class="btn-shimmer btn-ghost" disabled>Terkunci</button>`;
      } else if (!isIdentityReady) {
        btnHtml = `<button class="btn-shimmer btn-ghost" disabled title="Wajib isi Nama Lengkap dan Divisi / Unit Kerja terlebih dahulu">🔒 Isi Nama &amp; Unit Dulu</button>`;
      } else {
        btnHtml = `<button class="btn-shimmer btn-primary" onclick="castVote('${c.id}')">🗳️ Vote Video Ini</button>`;
      }

      return `
        <article class="video-card ${isMyPick ? "voted-card" : ""}" onmousemove="tiltCard(event, this)" onmouseleave="resetTilt(this)">
          <div class="video-frame-box">
            <span class="video-number-tag">KANDIDAT #0${idx + 1}</span>
            ${buildEmbedMedia(c.url)}
          </div>
          <div class="card-body">
            <div>
              <h3 class="card-title">${escapeHtml(c.title)}</h3>
              <div class="card-team">🏢 ${escapeHtml(c.team)}</div>
            </div>
            <div class="card-footer">
              <span class="vote-counter-pill" id="card-votes-${c.id}">🔥 ${c.votes || 0} Suara</span>
              ${btnHtml}
            </div>
          </div>
        </article>
      `;
    })
    .join("");
}

function updateVoteCountsOnly() {
  (appState.candidates || []).forEach(c => {
    const el = document.getElementById("card-votes-" + c.id);
    if (el) el.innerText = `🔥 ${c.votes || 0} Suara`;
  });
}

function tiltCard(e, el) {
  const rect = el.getBoundingClientRect();
  const x = (e.clientX - rect.left) / rect.width - 0.5;
  const y = (e.clientY - rect.top) / rect.height - 0.5;
  el.style.transform = `perspective(900px) rotateY(${x * 5}deg) rotateX(${-y * 5}deg) translateY(-4px)`;
}

function resetTilt(el) {
  el.style.transform = "perspective(900px) rotateY(0deg) rotateX(0deg) translateY(0)";
}

async function castVote(candidateId) {
  if (appState.status === "CLOSED") {
    alert("Maaf, sesi voting sudah ditutup oleh panitia.");
    return;
  }

  const name = document.getElementById("voter-name").value.trim();
  const unit = document.getElementById("voter-unit").value.trim();
  if (!name) {
    alert("Harap isi Nama Lengkap kamu terlebih dahulu sebelum memilih video!");
    document.getElementById("voter-name").focus();
    return;
  }
  if (!unit) {
    alert("Harap isi Divisi / Unit Kerja kamu terlebih dahulu sebelum memilih video!");
    document.getElementById("voter-unit").focus();
    return;
  }

  if (localStorage.getItem(APP_CONFIG.STORAGE_KEY_VOTED)) {
    alert("Perangkat ini sudah digunakan untuk memberikan suara!");
    return;
  }

  const result = await submitVoteToBackend(name, unit, candidateId);
  if (!result.ok) {
    renderAll();
    if (result.reason === "ALREADY_VOTED") {
      alert("Suara dari perangkat ini sudah tercatat sebelumnya.");
    } else if (result.reason === "MISSING_IDENTITY") {
      alert("Nama Lengkap dan Divisi / Unit Kerja wajib diisi terlebih dahulu.");
    } else {
      alert("Gagal mengirim suara ke server. Coba beberapa detik lagi.");
    }
    return;
  }

  if (isAdminUnlocked) {
    await pullFromCloud();
  }

  fireConfetti();
  spawnLiveToast(result.logMsg);
  renderAll();
}

function renderQuickCount() {
  const candidates = Array.isArray(appState.candidates) ? appState.candidates : [];
  const sorted = [...candidates].sort((a, b) => (b.votes || 0) - (a.votes || 0));
  const totalVotes = sorted.reduce((acc, item) => acc + (Number(item.votes) || 0), 0);
  document.getElementById("qc-total-votes").innerText = totalVotes;

  const list = document.getElementById("leaderboard-list");
  if (sorted.length === 0) {
    list.innerHTML = `
      <div class="admin-card" style="text-align: center; padding: 28px; color: #94a3b8;">
        Belum ada data video yang dimuat dari server.
      </div>
    `;
    return;
  }

  list.innerHTML = sorted
    .map((c, idx) => {
      const v = Number(c.votes) || 0;
      const pct = totalVotes > 0 ? Math.round((v / totalVotes) * 100) : 0;
      const medal = idx === 0 && v > 0 ? "🥇" : idx === 1 && v > 0 ? "🥈" : idx === 2 && v > 0 ? "🥉" : `#${idx + 1}`;

      return `
        <div class="lb-row ${idx === 0 && v > 0 ? "rank-1" : ""}">
          <div class="lb-top">
            <div class="lb-rank-info">
              <div class="rank-badge">${medal}</div>
              <div>
                <div class="lb-title">${escapeHtml(c.title)}</div>
                <div class="lb-sub">🏢 ${escapeHtml(c.team)}</div>
              </div>
            </div>
            <div class="lb-score">
              <strong>${v} Suara</strong>
              <span>${pct}%</span>
            </div>
          </div>
          <div class="bar-track">
            <div class="bar-fill" style="width: ${pct}%;"></div>
          </div>
        </div>
      `;
    })
    .join("");
}

async function handleSimulateVote() {
  if (!isAdminUnlocked) return;
  const logMsg = await simulateVoteInBackend();
  if (!logMsg) return;
  spawnLiveToast(logMsg);
  renderQuickCount();
  updateVoteCountsOnly();
  renderAuditLogTable();
}

function openQrModal() {
  const finalUrl = window.location.origin + window.location.pathname;
  const container = document.getElementById("qr-code-container");
  container.innerHTML = QrSvgEngine.renderSvg(finalUrl, 230);
  document.getElementById("qr-url-text").innerText = finalUrl;
  document.getElementById("qr-modal").style.display = "flex";
}

function closeQrModal() {
  document.getElementById("qr-modal").style.display = "none";
}

function toggleFullscreen() {
  if (!document.fullscreenElement) {
    document.documentElement.requestFullscreen().catch(() => {});
  } else {
    document.exitFullscreen().catch(() => {});
  }
}

function startWinnerReveal() {
  const candidates = Array.isArray(appState.candidates) ? appState.candidates : [];
  if (candidates.length === 0) {
    alert("Belum ada video peserta yang dimuat dari server! Pastikan server sudah terhubung (status hijau) sebelum membuka Reveal Pemenang.");
    return;
  }

  const totalVotes = candidates.reduce((acc, item) => acc + (Number(item.votes) || 0), 0);
  if (totalVotes <= 0) {
    alert("Belum ada suara yang masuk (Total: 0 Suara)! Minimal harus ada 1 suara masuk sebelum mengumumkan pemenang.");
    return;
  }

  const modal = document.getElementById("reveal-modal");
  const stage = document.getElementById("reveal-stage");
  modal.style.display = "flex";

  let count = 5;
  stage.innerHTML = `
    <div class="retro-tag modal-tag">Grand Finale Reveal</div>
    <h3 class="modal-heading">Menghitung Hasil Akhir...</h3>
    <div class="countdown-big" id="cd-num">${count}</div>
  `;

  const timer = setInterval(() => {
    count--;
    if (count > 0) {
      document.getElementById("cd-num").innerText = count;
    } else {
      clearInterval(timer);
      fireConfetti();
      const sorted = [...candidates]
        .filter(c => (Number(c.votes) || 0) > 0)
        .sort((a, b) => (Number(b.votes) || 0) - (Number(a.votes) || 0));
      const top3 = sorted.slice(0, 3);
      const medals = ["🥇 JUARA 1", "🥈 JUARA 2", "🥉 JUARA 3"];

      stage.innerHTML = `
        <div class="retro-tag modal-tag">BCA Serang Year-End Awards 2026</div>
        <h2 style="font-size: 24px; font-weight: 900; color: var(--bca-gold); margin-bottom: 16px;">🏆 PEMENANG VIDEO TERBAIK!</h2>
        <div class="podium-list">
          ${top3
            .map(
              (w, i) => `
              <div class="podium-item ${i === 0 ? "champion" : ""}">
                <div>
                  <div style="font-size: 11px; font-weight: 900; color: var(--neon-cyan);">${medals[i]}</div>
                  <div style="font-size: 15px; font-weight: 800; color: #fff;">${escapeHtml(w.title)}</div>
                  <div style="font-size: 12px; color: #94a3b8;">${escapeHtml(w.team)}</div>
                </div>
                <div style="font-size: 18px; font-weight: 900; color: var(--bca-gold);">${w.votes || 0} Suara</div>
              </div>
            `
            )
            .join("")}
        </div>
        <button class="btn-shimmer btn-primary full-width" onclick="document.getElementById('reveal-modal').style.display='none'">Tutup Panggung Pemenang</button>
      `;
    }
  }, 950);
}

async function verifyAdminPin() {
  const val = document.getElementById("admin-pin-input").value.trim();
  if (!val) {
    alert("Masukkan PIN rahasia panitia terlebih dahulu.");
    return;
  }

  const res = await verifyPinOnServer(val);
  if (res.ok) {
    isAdminUnlocked = true;
    document.getElementById("admin-pin-input").value = "";
    document.getElementById("admin-login-box").style.display = "none";
    document.getElementById("admin-dashboard").style.display = "block";
    document.getElementById("btn-sim-vote").style.display = "inline-flex";
    document.getElementById("btn-toggle-voting").innerText =
      appState.status === "OPEN" ? "Status Voting: BUKA (Klik untuk Tutup)" : "Status Voting: DITUTUP (Klik untuk Buka)";
    const ok = await pullFromCloud();
    updateSyncLabels(ok);
    renderAdminCandidates();
    renderAuditLogTable();
  } else if (res.reason === "LOCKED_TEMP") {
    alert("Terlalu banyak percobaan salah! Tunggu 1 menit sebelum mencoba kembali.");
  } else if (res.reason === "API_NOT_FOUND") {
    alert("Endpoint /api/vote tidak ditemukan! Pastikan file api/vote.js sudah ada di repository GitHub.");
  } else if (res.reason === "SERVER_ERROR") {
    alert("Terjadi gangguan server: " + (res.detail || "Periksa pengaturan Vercel."));
  } else {
    alert("PIN salah! Pastikan kamu memasukkan nilai ADMIN_PIN yang tersimpan di Vercel (lalu sudah di-Redeploy).");
  }
}

function lockAdminSession() {
  isAdminUnlocked = false;
  sessionAdminPin = "";
  appState.voters = {};
  document.getElementById("admin-dashboard").style.display = "none";
  document.getElementById("admin-login-box").style.display = "block";
  document.getElementById("btn-sim-vote").style.display = "none";
  document.getElementById("nav-admin").style.display = "none";
  switchView("vote");
}

async function handleConnectFirebase() {
  const ok = await pullFromCloud();
  updateSyncLabels(ok);
  renderAll();
  alert(ok ? "Sinkronisasi server berhasil!" : `Gagal terhubung: ${lastServerError || "Periksa NPOINT_URL di Vercel."}`);
}

async function handleToggleVoting() {
  appState.status = appState.status === "OPEN" ? "CLOSED" : "OPEN";
  document.getElementById("btn-toggle-voting").innerText =
    appState.status === "OPEN" ? "Status Voting: BUKA (Klik untuk Tutup)" : "Status Voting: DITUTUP (Klik untuk Buka)";
  await pushToCloud();
  renderAll();
}

async function handleAddCandidate() {
  const title = document.getElementById("new-vid-title").value.trim();
  const team = document.getElementById("new-vid-team").value.trim() || "Tim BCA Serang";
  const url = document.getElementById("new-vid-url").value.trim();

  if (!title || !url) {
    alert("Judul karya dan Link Video wajib diisi!");
    return;
  }

  appState.candidates.push({
    id: "vid_" + Date.now(),
    title,
    team,
    url,
    votes: 0
  });

  document.getElementById("new-vid-title").value = "";
  document.getElementById("new-vid-team").value = "";
  document.getElementById("new-vid-url").value = "";

  await pushToCloud();
  renderAll();
}

async function handleDeleteCandidate(id) {
  if (!confirm("Hapus video peserta ini dari daftar lomba?")) return;
  appState.candidates = appState.candidates.filter(c => c.id !== id);
  await pushToCloud();
  renderAll();
}

function renderAdminCandidates() {
  const box = document.getElementById("admin-candidate-list");
  box.innerHTML = (appState.candidates || [])
    .map(
      (c, i) => `
      <div class="admin-item-row">
        <div>
          <strong style="color:#fff;">#${i + 1} ${escapeHtml(c.title)}</strong>
          <div style="font-size:12px; color:#94a3b8;">${escapeHtml(c.team)} • <span style="color:var(--neon-cyan);">${c.votes || 0} Suara</span></div>
        </div>
        <button class="btn-shimmer btn-pink btn-delete-sm" onclick="handleDeleteCandidate('${c.id}')">Hapus</button>
      </div>
    `
    )
    .join("");
}

/* ============================================================================
   AUDIT LOG PEMILIH REALTIME (ADMIN ONLY)
   ============================================================================ */
function formatVoteTime(ts) {
  const num = Number(ts);
  if (!num) return "-";
  const d = new Date(num);
  return d.toLocaleTimeString("id-ID", {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit"
  });
}

function getCandidateTitleMap() {
  const map = {};
  (appState.candidates || []).forEach((c, idx) => {
    map[c.id] = `#0${idx + 1} — ${c.title}`;
  });
  return map;
}

function renderAuditLogTable() {
  if (!isAdminUnlocked) return;
  const tbody = document.getElementById("audit-table-body");
  const countBadge = document.getElementById("audit-voter-count");
  const filterSelect = document.getElementById("audit-filter-candidate");
  const searchInput = document.getElementById("audit-search-input");
  if (!tbody || !filterSelect) return;

  const currentFilter = filterSelect.value || "ALL";
  const optionsHtml = ['<option value="ALL">Semua Video Kandidat</option>']
    .concat(
      (appState.candidates || []).map(
        (c, i) => `<option value="${escapeHtml(c.id)}">#0${i + 1} — ${escapeHtml(c.title)}</option>`
      )
    )
    .join("");
  filterSelect.innerHTML = optionsHtml;
  filterSelect.value = currentFilter;

  const candMap = getCandidateTitleMap();
  const rawEntries = Object.entries(appState.voters || {}).map(([devId, info]) => ({
    devId,
    name: (info && info.name) || "-",
    unit: (info && info.unit) || "-",
    candidateId: (info && info.candidateId) || "",
    ts: Number(info && info.ts) || 0
  }));

  rawEntries.sort((a, b) => b.ts - a.ts);
  if (countBadge) {
    countBadge.innerText = `Total: ${rawEntries.length} Pemilih`;
  }

  const query = (searchInput ? searchInput.value : "").trim().toLowerCase();
  const filtered = rawEntries.filter(row => {
    const matchCand = currentFilter === "ALL" || row.candidateId === currentFilter;
    const matchQuery =
      !query ||
      row.name.toLowerCase().includes(query) ||
      row.unit.toLowerCase().includes(query) ||
      row.devId.toLowerCase().includes(query);
    return matchCand && matchQuery;
  });

  if (filtered.length === 0) {
    tbody.innerHTML = `
      <tr>
        <td colspan="7" class="audit-empty-cell">
          ${rawEntries.length === 0 ? "Belum ada data suara masuk dari peserta." : "Tidak ada data pemilih yang cocok dengan pencarian."}
        </td>
      </tr>
    `;
    return;
  }

  tbody.innerHTML = filtered
    .map((row, index) => {
      const choiceLabel = candMap[row.candidateId] || row.candidateId || "Video Terhapus";
      const shortDev = row.devId.length > 14 ? row.devId.slice(0, 14) + "…" : row.devId;
      return `
        <tr>
          <td>${index + 1}</td>
          <td>${escapeHtml(formatVoteTime(row.ts))}</td>
          <td><strong style="color: #fff;">${escapeHtml(row.name)}</strong></td>
          <td>${escapeHtml(row.unit)}</td>
          <td><span class="audit-choice-badge">${escapeHtml(choiceLabel)}</span></td>
          <td><span class="audit-dev-code" title="${escapeHtml(row.devId)}">${escapeHtml(shortDev)}</span></td>
          <td>
            <button class="btn-shimmer btn-pink btn-void-sm" onclick="handleVoidVote('${escapeHtml(row.devId)}')">
              Anulir
            </button>
          </td>
        </tr>
      `;
    })
    .join("");
}

async function handleVoidVote(targetDevId) {
  if (!isAdminUnlocked) return;
  const voter = appState.voters && appState.voters[targetDevId];
  const label = voter ? `${voter.name} (${voter.unit})` : targetDevId;
  if (!confirm(`Anulir suara milik "${label}"?\n\nPoin video yang dipilih akan otomatis dikurangi 1 dan perangkat tersebut bisa memilih ulang.`)) {
    return;
  }

  const ok = await voidVoteOnServer(targetDevId);
  if (ok) {
    renderAll();
    alert(`Suara milik "${label}" berhasil dianulir.`);
  } else {
    alert("Gagal menganulir suara di server. Coba sinkronkan ulang server.");
  }
}

function exportAuditCsv() {
  if (!isAdminUnlocked) return;
  const candMap = getCandidateTitleMap();
  const entries = Object.entries(appState.voters || {})
    .map(([devId, info]) => ({
      devId,
      name: (info && info.name) || "-",
      unit: (info && info.unit) || "-",
      candidateId: (info && info.candidateId) || "",
      ts: Number(info && info.ts) || 0
    }))
    .sort((a, b) => b.ts - a.ts);

  const rows = [["No", "Waktu Vote", "Nama Lengkap Pemilih", "Divisi / Unit", "Video yang Dipilih", "ID Perangkat"]];
  entries.forEach((row, idx) => {
    const choiceLabel = candMap[row.candidateId] || row.candidateId || "-";
    rows.push([
      idx + 1,
      `"${formatVoteTime(row.ts)}"`,
      `"${row.name.replace(/"/g, '""')}"`,
      `"${row.unit.replace(/"/g, '""')}"`,
      `"${choiceLabel.replace(/"/g, '""')}"`,
      `"${row.devId}"`
    ]);
  });

  const csvContent = "data:text/csv;charset=utf-8," + rows.map(e => e.join(",")).join("\n");
  const link = document.createElement("a");
  link.setAttribute("href", encodeURI(csvContent));
  link.setAttribute("download", "Audit_Log_Pemilih_BCA_2026.csv");
  document.body.appendChild(link);
  link.click();
  link.remove();
}

async function handleResetVotes() {
  if (!confirm("Bersihkan semua suara uji coba menjadi 0 dan buka kunci voting?")) return;
  appState.candidates.forEach(c => (c.votes = 0));
  appState.voters = {};
  appState.recentLogs = [];
  myCloudVote = null;
  localStorage.removeItem(APP_CONFIG.STORAGE_KEY_VOTED);
  await pushToCloud();
  renderAll();
  alert("Seluruh suara dan riwayat uji coba berhasil dibersihkan ke 0!");
}

function exportCsv() {
  const rows = [["Peringkat", "Judul Video", "Tim / Divisi", "Jumlah Suara"]];
  const sorted = [...appState.candidates].sort((a, b) => (b.votes || 0) - (a.votes || 0));
  sorted.forEach((c, idx) => {
    rows.push([idx + 1, `"${c.title.replace(/"/g, '""')}"`, `"${c.team.replace(/"/g, '""')}"`, c.votes || 0]);
  });
  const csvContent = "data:text/csv;charset=utf-8," + rows.map(e => e.join(",")).join("\n");
  const link = document.createElement("a");
  link.setAttribute("href", encodeURI(csvContent));
  link.setAttribute("download", "Hasil_Voting_Video_BCA_2026.csv");
  document.body.appendChild(link);
  link.click();
  link.remove();
}

function fireConfetti() {
  const canvas = document.getElementById("confetti-canvas");
  const ctx = canvas.getContext("2d");
  canvas.width = window.innerWidth;
  canvas.height = window.innerHeight;

  const palette = ["#00f0ff", "#ff2a85", "#f5b841", "#005baa", "#22c55e"];
  const particles = Array.from({ length: 90 }, () => ({
    x: Math.random() * canvas.width,
    y: Math.random() * canvas.height - canvas.height,
    w: Math.random() * 10 + 5,
    h: Math.random() * 6 + 4,
    color: palette[Math.floor(Math.random() * palette.length)],
    vy: Math.random() * 4 + 2.5,
    vx: (Math.random() - 0.5) * 3,
    rot: Math.random() * 360
  }));

  let frame = 0;
  function tick() {
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    particles.forEach(p => {
      p.y += p.vy;
      p.x += p.vx;
      p.rot += 5;
      ctx.save();
      ctx.translate(p.x, p.y);
      ctx.rotate((p.rot * Math.PI) / 180);
      ctx.fillStyle = p.color;
      ctx.fillRect(-p.w / 2, -p.h / 2, p.w, p.h);
      ctx.restore();
    });
    frame++;
    if (frame < 120) requestAnimationFrame(tick);
    else ctx.clearRect(0, 0, canvas.width, canvas.height);
  }
  tick();
}

async function bootstrapApp() {
  loadVoterProfile();
  setupSecretAdminTrigger();
  const connected = await pullFromCloud();
  updateSyncLabels(connected);

  if (!connected) {
    const localRaw = localStorage.getItem(APP_CONFIG.STORAGE_KEY_STATE);
    if (localRaw) {
      try {
        appState = JSON.parse(localRaw);
      } catch (e) {}
    }
  }

  renderAll();

  setInterval(async () => {
    const updated = await pullFromCloud();
    updateSyncLabels(updated);
    if (updated) {
      checkNewLiveToast();
      renderQuickCount();
      updateVoteCountsOnly();
      renderVotingCards();
      if (isAdminUnlocked) {
        renderAuditLogTable();
      }
    }
  }, 2500);
}

window.addEventListener("DOMContentLoaded", bootstrapApp);
