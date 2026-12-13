const APP_CONFIG = {
  API_ENDPOINT: "/api/vote",
  STORAGE_KEY_STATE: "bca_2026_retro_state_v7",
  STORAGE_KEY_VOTED: "bca_2026_my_voted_id_v7",
  STORAGE_KEY_DEV: "bca_2026_device_id_v7",
  SESSION_KEY_TAB: "bca_2026_live_sid_v1"
};

let appState = { status: "OPEN", voterMode: "VIP_NO_UNIT", candidates: [], voters: {}, recentLogs: [] };
let myCloudVote = null;
let lastSeenLogId = "";
let sessionAdminPin = "";
let liveOnlineCount = 0;
let lastServerError = "";
let isMutationInFlight = false;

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
    if (res.ok) { sessionAdminPin = pin; return { ok: true }; }
    const data = await res.json().catch(() => ({}));
    return { ok: false, reason: res.status === 404 ? "API_NOT_FOUND" : (data.reason || "INVALID_PIN"), detail: data.error || "" };
  } catch (err) {
    return { ok: false, reason: "NETWORK_ERROR" };
  }
}

function applyServerState(data) {
  if (!data || !data.state) return;
  const rawVoters = data.state.voters;
  appState = {
    status: data.state.status === "CLOSED" ? "CLOSED" : "OPEN",
    voterMode: data.state.voterMode === "PARTICIPANT_WITH_UNIT" ? "PARTICIPANT_WITH_UNIT" : "VIP_NO_UNIT",
    candidates: Array.isArray(data.state.candidates) ? data.state.candidates : [],
    voters: rawVoters && typeof rawVoters === "object" && !Array.isArray(rawVoters) ? rawVoters : {},
    recentLogs: Array.isArray(data.state.recentLogs) ? data.state.recentLogs : []
  };

  if (typeof data.myVote !== "undefined") {
    myCloudVote = data.myVote || null;
    if (myCloudVote && myCloudVote.candidateId) localStorage.setItem(APP_CONFIG.STORAGE_KEY_VOTED, myCloudVote.candidateId);
    else localStorage.removeItem(APP_CONFIG.STORAGE_KEY_VOTED);
  }
  if (data.onlineCount) liveOnlineCount = Number(data.onlineCount) || 1;
  localStorage.setItem(APP_CONFIG.STORAGE_KEY_STATE, JSON.stringify({ ...appState, voters: {} }));
}

async function pullFromCloud() {
  if (isMutationInFlight) return false;
  try {
    const sid = encodeURIComponent(getLiveSessionId());
    const devId = encodeURIComponent(getDeviceId());
    const pinParam = sessionAdminPin ? `&pin=${encodeURIComponent(sessionAdminPin)}` : "";
    const res = await fetch(`${APP_CONFIG.API_ENDPOINT}?sid=${sid}&devId=${devId}${pinParam}&t=${Date.now()}`, { cache: "no-store" });
    const data = await res.json().catch(() => ({}));
    if (isMutationInFlight) return false;
    if (!res.ok) { lastServerError = data.error || data.reason || `HTTP ${res.status}`; return false; }
    if (data && data.ok && data.state) { lastServerError = ""; applyServerState(data); return true; }
  } catch (err) {
    lastServerError = "Koneksi terputus";
  }
  return false;
}

async function adminApiCall(action, payload = {}) {
  if (!sessionAdminPin) return { ok: false, reason: "NO_PIN", error: "Sesi admin terkunci." };
  isMutationInFlight = true;
  try {
    const res = await fetch(APP_CONFIG.API_ENDPOINT, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action, pin: sessionAdminPin, payload })
    });
    const data = await res.json().catch(() => ({}));
    if (res.ok && data && data.ok) { lastServerError = ""; applyServerState(data); return { ok: true, data }; }
    const errMsg = (data && (data.error || data.reason)) || `HTTP ${res.status}`;
    lastServerError = errMsg;
    return { ok: false, reason: (data && data.reason) || `HTTP_${res.status}`, error: errMsg };
  } catch (err) {
    lastServerError = err.message || "Network Error";
    return { ok: false, reason: "NETWORK_ERROR", error: lastServerError };
  } finally {
    isMutationInFlight = false;
  }
}

async function toggleVotingOnServer() { return await adminApiCall("toggle_voting", {}); }
async function setVoterModeOnServer(voterMode) { return await adminApiCall("set_voter_mode", { voterMode }); }
async function addCandidateOnServer(title, team, url) { return await adminApiCall("add_candidate", { title, team, url }); }
async function deleteCandidateOnServer(id) { return await adminApiCall("delete_candidate", { id }); }

async function resetVotesOnServer() {
  const res = await adminApiCall("reset_votes", {});
  if (res.ok) { myCloudVote = null; localStorage.removeItem(APP_CONFIG.STORAGE_KEY_VOTED); }
  return res;
}

async function voidVoteOnServer(targetDevId) {
  const res = await adminApiCall("void_vote", { devId: targetDevId });
  if (res.ok && targetDevId === getDeviceId()) { myCloudVote = null; localStorage.removeItem(APP_CONFIG.STORAGE_KEY_VOTED); }
  return res.ok;
}

async function simulateVoteInBackend() {
  const res = await adminApiCall("simulate_vote", {});
  if (res.ok && res.data) {
    if (appState.recentLogs && appState.recentLogs[0]) lastSeenLogId = appState.recentLogs[0].id;
    return { ok: true, logMsg: res.data.logMsg || "Simulasi suara berhasil dicatat!" };
  }
  return { ok: false, error: res.error || "Gagal simulasi vote" };
}

async function submitVoteToBackend(name, unit, candidateId) {
  const devId = getDeviceId();
  isMutationInFlight = true;
  try {
    const res = await fetch(APP_CONFIG.API_ENDPOINT, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "vote", pin: sessionAdminPin || "", payload: { devId, name, unit, candidateId } })
    });
    const data = await res.json().catch(() => ({}));
    if (res.ok && data && data.ok) {
      lastServerError = "";
      applyServerState(data);
      if (appState.recentLogs && appState.recentLogs[0]) lastSeenLogId = appState.recentLogs[0].id;
      return { ok: true, logMsg: data.logMsg };
    }
    if (data && data.reason === "ALREADY_VOTED") {
      if (data.votedId) localStorage.setItem(APP_CONFIG.STORAGE_KEY_VOTED, data.votedId);
      isMutationInFlight = false;
      await pullFromCloud();
      return { ok: false, reason: "ALREADY_VOTED" };
    }
    return { ok: false, reason: (data && data.reason) || "ERROR", error: (data && (data.error || data.reason)) || `HTTP ${res.status}` };
  } catch (err) {
    return { ok: false, reason: "NETWORK_ERROR", error: err.message || "Koneksi terputus" };
  } finally {
    isMutationInFlight = false;
  }
}
