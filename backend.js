/* ============================================================================
   SECURE CLIENT BRIDGE — BCA Year-End Celebration 2026
   Seluruh koneksi database & PIN divalidasi di server (/api/vote).
   ============================================================================ */

const APP_CONFIG = {
  API_ENDPOINT: "/api/vote",
  STORAGE_KEY_STATE: "bca_2026_retro_state_v2",
  STORAGE_KEY_VOTED: "bca_2026_my_voted_id_v2",
  STORAGE_KEY_DEV: "bca_2026_device_id_v2",
  SESSION_KEY_TAB: "bca_2026_live_sid_v1"
};

let appState = {
  status: "OPEN",
  candidates: [],
  voters: {},
  recentLogs: []
};

let lastSeenLogId = "";
let sessionAdminPin = "";
let liveOnlineCount = 0;
let lastServerError = "";

function maskTrailingClue(str) {
  const clean = String(str || "").trim();
  if (!clean) return "***";
  if (clean.length === 1) return "*";
  if (clean.length === 2) return "*" + clean.slice(-1);
  return "*".repeat(clean.length - 2) + clean.slice(-2);
}

function getDeviceId() {
  let id = localStorage.getItem(APP_CONFIG.STORAGE_KEY_DEV);
  if (!id) {
    id = "DEV_" + Date.now() + "_" + Math.random().toString(36).substring(2, 8).toUpperCase();
    localStorage.setItem(APP_CONFIG.STORAGE_KEY_DEV, id);
  }
  return id;
}

function getLiveSessionId() {
  let sid = sessionStorage.getItem(APP_CONFIG.SESSION_KEY_TAB);
  if (!sid) {
    sid = "SID_" + Date.now() + "_" + Math.random().toString(36).substring(2, 8).toUpperCase();
    sessionStorage.setItem(APP_CONFIG.SESSION_KEY_TAB, sid);
  }
  return sid;
}

async function verifyPinOnServer(pin) {
  try {
    const res = await fetch(APP_CONFIG.API_ENDPOINT, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "verify_pin", pin })
    });
    if (res.ok) {
      sessionAdminPin = pin;
      return { ok: true };
    }
    const data = await res.json().catch(() => ({}));
    if (res.status === 404) {
      return { ok: false, reason: "API_NOT_FOUND" };
    }
    return { ok: false, reason: data.reason || (res.status === 401 ? "INVALID_PIN" : "SERVER_ERROR"), detail: data.error || "" };
  } catch (err) {
    return { ok: false, reason: "NETWORK_ERROR" };
  }
}

async function pullFromCloud() {
  try {
    const sid = encodeURIComponent(getLiveSessionId());
    const res = await fetch(`${APP_CONFIG.API_ENDPOINT}?sid=${sid}&t=${Date.now()}`);
    const data = await res.json().catch(() => ({}));

    if (!res.ok) {
      lastServerError = data.error || data.reason || `HTTP ${res.status}`;
      return false;
    }

    if (data && data.ok && data.state) {
      appState = data.state;
      liveOnlineCount = Number(data.onlineCount) || 1;
      lastServerError = "";

      const devId = getDeviceId();
      if (!appState.voters || !appState.voters[devId]) {
        localStorage.removeItem(APP_CONFIG.STORAGE_KEY_VOTED);
      }
      localStorage.setItem(APP_CONFIG.STORAGE_KEY_STATE, JSON.stringify(appState));
      return true;
    }
  } catch (err) {
    lastServerError = "Koneksi terputus";
  }
  return false;
}

async function pushToCloud() {
  localStorage.setItem(APP_CONFIG.STORAGE_KEY_STATE, JSON.stringify(appState));
  if (!sessionAdminPin) return false;

  try {
    const res = await fetch(APP_CONFIG.API_ENDPOINT, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "admin_sync",
        pin: sessionAdminPin,
        payload: { state: appState }
      })
    });
    const data = await res.json().catch(() => ({}));
    if (data && data.ok && data.state) {
      appState = data.state;
      if (data.onlineCount) liveOnlineCount = Number(data.onlineCount);
      return true;
    }
    lastServerError = data.error || data.reason || `HTTP ${res.status}`;
  } catch (err) {
    lastServerError = "Gagal menyimpan ke server";
  }
  return false;
}

async function submitVoteToBackend(name, unit, candidateId) {
  const devId = getDeviceId();
  try {
    const res = await fetch(APP_CONFIG.API_ENDPOINT, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "vote",
        payload: { devId, name, unit, candidateId }
      })
    });
    const data = await res.json().catch(() => ({}));

    if (data && data.ok) {
      appState = data.state;
      if (data.onlineCount) liveOnlineCount = Number(data.onlineCount);
      localStorage.setItem(APP_CONFIG.STORAGE_KEY_VOTED, candidateId);
      localStorage.setItem(APP_CONFIG.STORAGE_KEY_STATE, JSON.stringify(appState));
      if (appState.recentLogs && appState.recentLogs[0]) {
        lastSeenLogId = appState.recentLogs[0].id;
      }
      return { ok: true, logMsg: data.logMsg };
    }

    if (data && data.reason === "ALREADY_VOTED") {
      if (data.votedId) localStorage.setItem(APP_CONFIG.STORAGE_KEY_VOTED, data.votedId);
      await pullFromCloud();
      return { ok: false, reason: "ALREADY_VOTED" };
    }

    return { ok: false, reason: (data && data.reason) || "ERROR" };
  } catch (err) {
    return { ok: false, reason: "NETWORK_ERROR" };
  }
}

async function simulateVoteInBackend() {
  if (!sessionAdminPin || !appState.candidates || appState.candidates.length === 0) return null;
  const sampleVoters = [
    { name: "Rina", unit: "CSO" },
    { name: "Dimas", unit: "Kredit" },
    { name: "Sari", unit: "Teller" },
    { name: "Budi", unit: "Operasional" },
    { name: "Nadia", unit: "Prioritas" },
    { name: "Fajar", unit: "Back Office" }
  ];
  const pick = appState.candidates[Math.floor(Math.random() * appState.candidates.length)];
  const who = sampleVoters[Math.floor(Math.random() * sampleVoters.length)];

  pick.votes = (Number(pick.votes) || 0) + 1;
  const logMsg = `${maskTrailingClue(who.name)} (${maskTrailingClue(who.unit)}) telah memberikan suara rahasia! 🤫`;
  const logEntry = { id: "LOG_" + Date.now(), text: logMsg };
  appState.recentLogs = [logEntry, ...(appState.recentLogs || [])].slice(0, 15);
  lastSeenLogId = logEntry.id;

  await pushToCloud();
  return logMsg;
}
