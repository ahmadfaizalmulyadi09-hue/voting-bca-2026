/* ============================================================================
   FRONTEND UI & INTERACTION MODULE — BCA Year-End Celebration 2026
   ============================================================================ */

let isAdminUnlocked = false;

function escapeHtml(str) {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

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
}

function loadVoterProfile() {
  const n = localStorage.getItem("bca_2026_vname");
  const u = localStorage.getItem("bca_2026_vunit");
  if (n) document.getElementById("voter-name").value = n;
  if (u) document.getElementById("voter-unit").value = u;
}

function switchView(view) {
  document.getElementById("view-vote").style.display = view === "vote" ? "block" : "none";
  document.getElementById("view-qc").style.display = view === "qc" ? "block" : "none";
  document.getElementById("view-admin").style.display = view === "admin" ? "block" : "none";

  document.getElementById("nav-vote").classList.toggle("active", view === "vote");
  document.getElementById("nav-qc").classList.toggle("active", view === "qc");
  document.getElementById("nav-admin").classList.toggle("active", view === "admin");

  if (view === "qc") renderQuickCount();
  if (view === "admin" && isAdminUnlocked) renderAdminCandidates();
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

function spawnLiveToast(text) {
  const stack = document.getElementById("live-toast-stack");
  const item = document.createElement("div");
  item.className = "live-toast";
  item.innerHTML = `⚡ <strong>LIVE VOTE:</strong> ${escapeHtml(text)}`;
  stack.prepend(item);

  setTimeout(() => {
    item.style.opacity = "0";
    item.style.transition = "opacity 0.4s ease";
    setTimeout(() => item.remove(), 400);
  }, 4200);
}

function updateRandomOnlineCounter() {
  const base = Math.max(12, Object.keys(appState.voters || {}).length + 14);
  const jitter = Math.floor(Math.random() * 5) - 2;
  document.getElementById("live-traffic-text").innerText = `LIVE TRAFFIC: ${base + jitter} ONLINE`;
}

function updateSyncLabels(isCloud) {
  const qcLabel = document.getElementById("qc-sync-label");
  const adminStatus = document.getElementById("firebase-conn-status");
  if (isCloud) {
    qcLabel.innerHTML = "🟢 Live Cloud Sync (Online Database Aktif)";
    qcLabel.style.color = "#4ade80";
    if (adminStatus) adminStatus.innerText = "✅ Terhubung ke Cloud Database: " + activeDbUrl;
  } else {
    qcLabel.innerHTML = "🟡 Mode Lokal (Isi URL Database di Admin untuk Multi-HP)";
    qcLabel.style.color = "#f5b841";
    if (adminStatus) adminStatus.innerText = "⚠️ Belum terhubung ke database online.";
  }
}

function renderAll() {
  renderVotingCards();
  renderQuickCount();
  if (isAdminUnlocked) renderAdminCandidates();
}

function renderVotingCards() {
  const grid = document.getElementById("video-grid");
  const devId = getDeviceId();
  const myVotedId =
    localStorage.getItem(APP_CONFIG.STORAGE_KEY_VOTED) ||
    (appState.voters[devId] && appState.voters[devId].candidateId) ||
    "";
  const badge = document.getElementById("voter-status-badge");

  if (appState.status === "CLOSED") {
    badge.className = "vote-status-badge locked";
    badge.innerText = "🔒 Voting Ditutup Panitia";
  } else if (myVotedId) {
    badge.className = "vote-status-badge locked";
    badge.innerText = "✅ Suara Kamu Sudah Masuk!";
  } else {
    badge.className = "vote-status-badge";
    badge.innerText = "✅ Hak Suara: Tersedia (1x)";
  }

  grid.innerHTML = appState.candidates
    .map((c, idx) => {
      const isMyPick = myVotedId === c.id;
      let btnHtml = "";
      if (isMyPick) {
        btnHtml = `<button class="btn-shimmer btn-gold" disabled>⭐ Pilihan Kamu</button>`;
      } else if (myVotedId || appState.status === "CLOSED") {
        btnHtml = `<button class="btn-shimmer btn-ghost" disabled>Terkunci</button>`;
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
  appState.candidates.forEach(c => {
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
  const unit = document.getElementById("voter-unit").value.trim() || "-";
  if (!name) {
    alert("Harap isi Nama Lengkap kamu terlebih dahulu sebelum memilih video!");
    document.getElementById("voter-name").focus();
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
    }
    return;
  }

  fireConfetti();
  spawnLiveToast(result.logMsg);
  renderAll();
}

function renderQuickCount() {
  const sorted = [...appState.candidates].sort((a, b) => (b.votes || 0) - (a.votes || 0));
  const totalVotes = sorted.reduce((acc, item) => acc + (Number(item.votes) || 0), 0);
  document.getElementById("qc-total-votes").innerText = totalVotes;

  const list = document.getElementById("leaderboard-list");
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
  const logMsg = await simulateVoteInBackend();
  if (!logMsg) return;
  spawnLiveToast(logMsg);
  renderQuickCount();
  updateVoteCountsOnly();
}

function openQrModal() {
  const shareUrl = new URL(window.location.href);
  if (activeDbUrl) {
    shareUrl.searchParams.set("db", activeDbUrl);
  }
  const finalUrl = shareUrl.toString();
  document.getElementById("qr-code-img").src =
    `https://api.qrserver.com/v1/create-qr-code/?size=260x260&margin=6&data=${encodeURIComponent(finalUrl)}`;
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
      const sorted = [...appState.candidates].sort((a, b) => (b.votes || 0) - (a.votes || 0));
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

function verifyAdminPin() {
  const val = document.getElementById("admin-pin-input").value.trim();
  if (val === APP_CONFIG.ADMIN_PIN) {
    isAdminUnlocked = true;
    document.getElementById("admin-login-box").style.display = "none";
    document.getElementById("admin-dashboard").style.display = "block";
    updateSyncLabels(!!activeDbUrl);
    renderAdminCandidates();
  } else {
    alert("PIN salah! Gunakan PIN default: " + APP_CONFIG.ADMIN_PIN);
  }
}

async function handleConnectFirebase() {
  const raw = document.getElementById("firebase-url-input").value.trim().replace(/\/+$/, "");
  if (!raw || !raw.startsWith("https://")) {
    alert("Masukkan URL database online yang valid (diawali https://...)");
    return;
  }
  activeDbUrl = raw;
  localStorage.setItem(APP_CONFIG.STORAGE_KEY_DB, activeDbUrl);
  await pullFromCloud();
  updateSyncLabels(true);
  renderAll();
  alert("Berhasil terhubung ke Online Database!");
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
  box.innerHTML = appState.candidates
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

async function handleResetVotes() {
  if (!confirm("Reset semua perolehan suara menjadi 0 dan buka kunci voting?")) return;
  appState.candidates.forEach(c => (c.votes = 0));
  appState.voters = {};
  appState.recentLogs = [];
  localStorage.removeItem(APP_CONFIG.STORAGE_KEY_VOTED);
  await pushToCloud();
  renderAll();
  alert("Semua suara berhasil di-reset ke 0!");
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
  activeDbUrl = resolveDbUrl();

  if (activeDbUrl) {
    document.getElementById("firebase-url-input").value = activeDbUrl;
    updateSyncLabels(true);
    await pullFromCloud();
  } else {
    const localRaw = localStorage.getItem(APP_CONFIG.STORAGE_KEY_STATE);
    if (localRaw) {
      try {
        appState = JSON.parse(localRaw);
      } catch (e) {}
    }
    updateSyncLabels(false);
  }

  renderAll();

  setInterval(async () => {
    updateRandomOnlineCounter();
    if (activeDbUrl) {
      const updated = await pullFromCloud();
      if (updated) {
        checkNewLiveToast();
        renderQuickCount();
        updateVoteCountsOnly();
      }
    }
  }, 2500);
}

window.addEventListener("DOMContentLoaded", bootstrapApp);
