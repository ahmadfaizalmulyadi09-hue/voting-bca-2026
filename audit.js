const AuditLogModule = (() => {
  let lastCandidateSignature = "";
  const esc = str => String(str || "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  const formatTime = ts => Number(ts) ? new Date(Number(ts)).toLocaleTimeString("id-ID", { hour: "2-digit", minute: "2-digit", second: "2-digit" }) : "-";
  const isSuspectName = name => { const c = String(name || "").trim(); return c.length < 3 || !/[aiueoAIUEO]/.test(c) || /(.)\1{3,}/.test(c); };

  function getCandidateMetaMap() {
    const map = {}, colors = ["badge-cyan", "badge-gold", "badge-green"];
    const list = (typeof appState !== "undefined" && Array.isArray(appState.candidates)) ? appState.candidates : [];
    list.forEach((c, idx) => { map[c.id] = { label: `#0${idx + 1} ${c.title}`, colorClass: colors[idx % colors.length] }; });
    return map;
  }

  function render() {
    if (typeof isAdminUnlocked === "undefined" || !isAdminUnlocked) return;
    const tbody = document.getElementById("audit-table-body");
    const countBadge = document.getElementById("audit-voter-count");
    const filterSelect = document.getElementById("audit-filter-candidate");
    const searchInput = document.getElementById("audit-search-input");
    const legacyBanner = document.getElementById("audit-legacy-note");
    if (!tbody || !filterSelect) return;

    const candidates = (typeof appState !== "undefined" && Array.isArray(appState.candidates)) ? appState.candidates : [];
    const sig = candidates.map(c => `${c.id}:${c.title}`).join("|");
    if (sig !== lastCandidateSignature) {
      const prevVal = filterSelect.value || "ALL";
      filterSelect.innerHTML = ['<option value="ALL">Semua Video Kandidat</option>'].concat(candidates.map((c, i) => `<option value="${esc(c.id)}">#0${i + 1} — ${esc(c.title)}</option>`)).join("");
      filterSelect.value = prevVal;
      lastCandidateSignature = sig;
    }

    const votersObj = (typeof appState !== "undefined" && appState.voters && typeof appState.voters === "object" && !Array.isArray(appState.voters)) ? appState.voters : {};
    const candMap = getCandidateMetaMap();
    const entries = Object.entries(votersObj).map(([devId, info]) => ({
      devId,
      name: (info && info.name) || "-",
      unit: (info && info.unit) || "-",
      role: (info && info.role) || "",
      candidateId: (info && info.candidateId) || "",
      deviceInfo: (info && info.deviceInfo) || "-",
      ip: (info && info.ip) || "-",
      ts: Number(info && info.ts) || 0
    })).sort((a, b) => b.ts - a.ts);

    const totalCandidateVotes = candidates.reduce((acc, c) => acc + (Number(c.votes) || 0), 0);
    if (legacyBanner) {
      if (totalCandidateVotes > entries.length) {
        legacyBanner.style.display = "block";
        legacyBanner.innerHTML = `ℹ️ Terdapat <strong>${totalCandidateVotes - entries.length} suara uji coba lama</strong> sebelum pencatatan Audit Log aktif. Klik <strong>Reset Semua Suara ke 0</strong> untuk membersihkan angka lama, atau klik <strong>⚡ Tes Simulasi</strong>.`;
      } else {
        legacyBanner.style.display = "none";
      }
    }

    const selectedCand = filterSelect.value || "ALL";
    const query = (searchInput ? searchInput.value : "").trim().toLowerCase();
    const filtered = entries.filter(row => {
      const okCand = selectedCand === "ALL" || row.candidateId === selectedCand;
      const okQuery = !query || row.name.toLowerCase().includes(query) || row.unit.toLowerCase().includes(query) || row.devId.toLowerCase().includes(query) || row.deviceInfo.toLowerCase().includes(query) || row.ip.toLowerCase().includes(query);
      return okCand && okQuery;
    });

    if (countBadge) countBadge.innerText = `Menampilkan ${filtered.length} dari ${entries.length} Suara`;
    if (filtered.length === 0) {
      tbody.innerHTML = `<tr><td colspan="9" class="audit-empty-cell">${entries.length === 0 ? "Belum ada data suara masuk. Klik '⚡ Tes Simulasi' atau lakukan voting dari Bilik Voting." : "Tidak ada data pemilih yang cocok."}</td></tr>`;
      return;
    }

    tbody.innerHTML = filtered.map((row, idx) => {
      const meta = candMap[row.candidateId] || { label: row.candidateId || "Video Terhapus", colorClass: "badge-gold" };
      const shortDev = row.devId.length > 12 ? row.devId.slice(0, 12) : row.devId;
      const suspect = isSuspectName(row.name);
      const isVip = row.role === "VIP" || row.unit === "Jajaran Atasan / VIP";
      const unitCell = isVip ? `<span class="audit-vip-pill">👑 ${esc(row.unit)}</span>` : esc(row.unit);
      return `
        <tr class="${suspect ? "audit-row-suspect" : ""}">
          <td>${idx + 1}</td>
          <td>${esc(formatTime(row.ts))}</td>
          <td><strong style="color:#fff;">${esc(row.name)}</strong> ${suspect ? `<span class="audit-suspect-tag">Terindikasi Asal</span>` : ""}</td>
          <td>${unitCell}</td>
          <td><span class="audit-choice-badge ${meta.colorClass}">${esc(meta.label)}</span></td>
          <td><span class="audit-dev-code">${esc(row.deviceInfo)}</span></td>
          <td><span class="audit-dev-code" title="${esc(row.devId)}">${esc(shortDev)}</span></td>
          <td><span class="audit-dev-code">${esc(row.ip)}</span></td>
          <td><button type="button" class="btn-shimmer btn-pink btn-void-sm" data-void-dev="${esc(row.devId)}">Anulir</button></td>
        </tr>
      `;
    }).join("");

    tbody.querySelectorAll("[data-void-dev]").forEach(btn => {
      btn.addEventListener("click", () => handleVoid(btn.getAttribute("data-void-dev")));
    });
  }

  async function syncNow() {
    if (typeof pullFromCloud === "function") {
      const ok = await pullFromCloud();
      if (typeof updateSyncLabels === "function") updateSyncLabels(ok);
      render();
      if (ok && typeof spawnLiveToast === "function") spawnLiveToast("Data Audit Log Pemilih berhasil disinkronkan!");
    }
  }

  async function handleVoid(targetDevId) {
    if (typeof isAdminUnlocked === "undefined" || !isAdminUnlocked || !targetDevId) return;
    const voter = appState.voters && appState.voters[targetDevId];
    const label = voter ? `${voter.name} (${voter.unit})` : targetDevId;
    if (!confirm(`Anulir suara milik "${label}"?`)) return;
    if (typeof voidVoteOnServer === "function") {
      const ok = await voidVoteOnServer(targetDevId);
      if (ok) { if (typeof renderAll === "function") renderAll(); render(); alert(`Suara "${label}" berhasil dianulir.`); }
      else alert("Gagal menganulir suara di server.");
    }
  }

  function exportCsv() {
    if (typeof isAdminUnlocked === "undefined" || !isAdminUnlocked) return;
    const votersObj = (typeof appState !== "undefined" && appState.voters) ? appState.voters : {};
    const candMap = getCandidateMetaMap();
    const entries = Object.entries(votersObj).map(([devId, info]) => ({ devId, name: (info && info.name) || "-", unit: (info && info.unit) || "-", candidateId: (info && info.candidateId) || "", deviceInfo: (info && info.deviceInfo) || "-", ip: (info && info.ip) || "-", ts: Number(info && info.ts) || 0 })).sort((a, b) => b.ts - a.ts);
    const rows = [["No", "Waktu Vote", "Nama Lengkap Pemilih", "Divisi / Unit", "Video yang Dipilih", "Perangkat / OS", "ID Perangkat", "IP Address"]];
    entries.forEach((row, idx) => {
      const meta = candMap[row.candidateId] || { label: row.candidateId || "-" };
      rows.push([idx + 1, `"${formatTime(row.ts)}"`, `"${row.name.replace(/"/g, '""')}"`, `"${row.unit.replace(/"/g, '""')}"`, `"${meta.label.replace(/"/g, '""')}"`, `"${row.deviceInfo.replace(/"/g, '""')}"`, `"${row.devId}"`, `"${row.ip}"`]);
    });
    const link = document.createElement("a");
    link.setAttribute("href", encodeURI("data:text/csv;charset=utf-8," + rows.map(e => e.join(",")).join("\n")));
    link.setAttribute("download", "Audit_Log_Pemilih_BCA_2026.csv");
    document.body.appendChild(link);
    link.click();
    link.remove();
  }

  function bindEvents() {
    document.getElementById("audit-search-input")?.addEventListener("input", render);
    document.getElementById("audit-filter-candidate")?.addEventListener("change", render);
    document.getElementById("audit-btn-refresh")?.addEventListener("click", syncNow);
    document.getElementById("audit-btn-export")?.addEventListener("click", exportCsv);
  }

  return { render, syncNow, handleVoid, exportCsv, bindEvents };
})();

window.renderAuditLogTable = function () { AuditLogModule.render(); };
window.addEventListener("DOMContentLoaded", () => { AuditLogModule.bindEvents(); });
