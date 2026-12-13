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

let myCloudVote = null;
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
    return {
      ok: false,
      reason: data.reason || (res.status === 401 ? "INVALID_PIN" : "SERVER_ERROR"),
      detail: data.error || ""
    };
  } catch (err) {
    return { ok: false, reason: "NETWORK_ERROR" };
  }
}

async function pullFromCloud() {
  try {
    const sid = encodeURIComponent(getLiveSessionId());
    const devId = encodeURIComponent(getDeviceId());
    const pinParam = sessionAdminPin ? `&pin=${encodeURIComponent(sessionAdminPin)}` : "";
    const res = await fetch(`${APP_CONFIG.API_ENDPOINT}?sid=${sid}&devId=${devId}${pinParam}&t=${Date.now()}`);
    const data = await res.json().catch(() => ({}));

    if (!res.ok) {
      lastServerError = data.error || data.reason || `HTTP ${res.status}`;
      return false;
    }

    if (data && data.ok && data.state) {
      appState = data.state;
      myCloudVote = data.myVote || null;
      liveOnlineCount = Number(data.onlineCount) || 1;
      lastServerError = "";

      if (myCloudVote && myCloudVote.candidateId) {
        localStorage.setItem(APP_CONFIG.STORAGE_KEY_VOTED, myCloudVote.candidateId);
      } else {
        localStorage.removeItem(APP_CONFIG.STORAGE_KEY_VOTED);
      }

      const safeCacheState = { ...appState, voters: {} };
      localStorage.setItem(APP_CONFIG.STORAGE_KEY_STATE, JSON.stringify(safeCacheState));
      return true;
    }
  } catch (err) {
    lastServerError = "Koneksi terputus";
  }
  return false;
}

async function pushToCloud() {
  const safeCacheState = { ...appState, voters: {} };
  localStorage.setItem(APP_CONFIG.STORAGE_KEY_STATE, JSON.stringify(safeCacheState));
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
      myCloudVote = data.myVote || { name, unit, candidateId, ts: Date.now() };
      if (data.onlineCount) liveOnlineCount = Number(data.onlineCount);
      localStorage.setItem(APP_CONFIG.STORAGE_KEY_VOTED, candidateId);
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

async function voidVoteOnServer(targetDevId) {
  if (!sessionAdminPin || !targetDevId) return false;
  try {
    const res = await fetch(APP_CONFIG.API_ENDPOINT, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "void_vote",
        pin: sessionAdminPin,
        payload: { devId: targetDevId }
      })
    });
    const data = await res.json().catch(() => ({}));
    if (data && data.ok && data.state) {
      appState = data.state;
      if (targetDevId === getDeviceId()) {
        myCloudVote = null;
        localStorage.removeItem(APP_CONFIG.STORAGE_KEY_VOTED);
      }
      return true;
    }
  } catch (err) {}
  return false;
}

async function simulateVoteInBackend() {
  if (!sessionAdminPin || !appState.candidates || appState.candidates.length === 0) return null;
  const sampleVoters = [
    { name: "Rina Wijaya", unit: "CSO" },
    { name: "Dimas Pratama", unit: "Kredit" },
    { name: "Sari Indah", unit: "Teller" },
    { name: "Budi Santoso", unit: "Operasional" },
    { name: "Nadia Putri", unit: "Prioritas" },
    { name: "Fajar Nugroho", unit: "Back Office" }
  ];
  const pick = appState.candidates[Math.floor(Math.random() * appState.candidates.length)];
  const who = sampleVoters[Math.floor(Math.random() * sampleVoters.length)];
  const now = Date.now();
  const simDevId = "SIM_" + now + "_" + Math.random().toString(36).substring(2, 5).toUpperCase();

  pick.votes = (Number(pick.votes) || 0) + 1;
  if (!appState.voters) appState.voters = {};
  appState.voters[simDevId] = {
    name: who.name,
    unit: who.unit,
    candidateId: pick.id,
    ts: now
  };

  const logMsg = `${maskTrailingClue(who.name)} (${maskTrailingClue(who.unit)}) telah memberikan suara rahasia! 🤫`;
  const logEntry = { id: "LOG_" + now, text: logMsg };
  appState.recentLogs = [logEntry, ...(appState.recentLogs || [])].slice(0, 15);
  lastSeenLogId = logEntry.id;

  await pushToCloud();
  return logMsg;
}
