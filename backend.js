/* ============================================================================
   SECURE CLIENT BRIDGE — BCA Year-End Celebration 2026
   Seluruh koneksi database & PIN divalidasi di server (/api/vote).
   ============================================================================ */

const APP_CONFIG = {
  API_ENDPOINT: "/api/vote",
  STORAGE_KEY_STATE: "bca_2026_retro_state_v2",
  STORAGE_KEY_VOTED: "bca_2026_my_voted_id_v2",
  STORAGE_KEY_DEV: "bca_2026_device_id_v2"
};

let appState = {
  status: "OPEN",
  candidates: [],
  voters: {},
  recentLogs: []
};

let lastSeenLogId = "";
let sessionAdminPin = "";

function getDeviceId() {
  let id = localStorage.getItem(APP_CONFIG.STORAGE_KEY_DEV);
  if (!id) {
    id = "DEV_" + Date.now() + "_" + Math.random().toString(36).substring(2, 8).toUpperCase();
    localStorage.setItem(APP_CONFIG.STORAGE_KEY_DEV, id);
  }
  return id;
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
    return { ok: false, reason: data.reason || "INVALID_PIN" };
  } catch (err) {
    return { ok: false, reason: "NETWORK_ERROR" };
  }
}

async function pullFromCloud() {
  try {
    const res = await fetch(`${APP_CONFIG.API_ENDPOINT}?t=${Date.now()}`);
    if (!res.ok) return false;
    const data = await res.json();

    if (data && data.ok && data.state) {
      appState = data.state;
      const devId = getDeviceId();
      if (!appState.voters || !appState.voters[devId]) {
        localStorage.removeItem(APP_CONFIG.STORAGE_KEY_VOTED);
      }
      localStorage.setItem(APP_CONFIG.STORAGE_KEY_STATE, JSON.stringify(appState));
      return true;
    }
  } catch (err) {
    console.warn("Cloud sync retry:", err);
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
    const data = await res.json();
    if (data && data.ok && data.state) {
      appState = data.state;
      return true;
    }
  } catch (err) {
    console.error("Cloud push error:", err);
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
    const data = await res.json();

    if (data && data.ok) {
      appState = data.state;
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
  const sampleNames = [
    "Rina (CSO)",
    "Dimas (Kredit)",
    "Sari (Teller)",
    "Budi (Operasional)",
    "Nadia (Prioritas)",
    "Fajar (Back Office)"
  ];
  const pick = appState.candidates[Math.floor(Math.random() * appState.candidates.length)];
  const who = sampleNames[Math.floor(Math.random() * sampleNames.length)];

  pick.votes = (Number(pick.votes) || 0) + 1;
  const logMsg = `${who} memilih "${pick.title}"`;
  const logEntry = { id: "LOG_" + Date.now(), text: logMsg };
  appState.recentLogs = [logEntry, ...(appState.recentLogs || [])].slice(0, 15);
  lastSeenLogId = logEntry.id;

  await pushToCloud();
  return logMsg;
}
