const FALLBACK_CANDIDATES = [
  { id: "vid_1", title: "1. Neon Nights KCU Serang (80s Remix)", team: "Tim Layanan & CSO", url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ", votes: 0 },
  { id: "vid_2", title: "2. Mesin Waktu 1986: Teller Bergoyang", team: "Tim Operasional & Teller", url: "https://www.youtube.com/watch?v=3JZ_D3ELwOQ", votes: 0 }
];

const APP_CONFIG = {
  API_ENDPOINT: "/api/vote",
  STORAGE_KEY_STATE: "bca_2026_retro_state_v13",
  STORAGE_KEY_VOTED: "bca_2026_my_voted_id_v13",
  STORAGE_KEY_DEV: "bca_2026_device_id_v13",
  SESSION_KEY_TAB: "bca_2026_live_sid_v1",
  SESSION_KEY_PIN: "bca_2026_admin_pin_v1"
};

let appState = {
  status: "OPEN",
  voterMode: "VIP_NO_UNIT",
  viewClosed: false,
  videosHidden: false,
  tieRevoteActive: false,
  tieCandidateIds: [],
  candidates: FALLBACK_CANDIDATES,
  voters: {},
  resetCounts: {},
  recentLogs: []
};

let myCloudVote = null;
let lastSeenLogId = "";
let sessionAdminPin = sessionStorage.getItem(APP_CONFIG.SESSION_KEY_PIN) || "";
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

function clearLocalVoteStateForIdentity(nameVal, unitVal, devIdHint) {
  localStorage.removeItem(APP_CONFIG.STORAGE_KEY_VOTED);
  myCloudVote = null;
  const targetDev = devIdHint || getDeviceId();
  const normName = String(nameVal || "").trim().toLowerCase().replace(/\s+/g, " ");
  const normUnit = String(unitVal || "").trim().toLowerCase().replace(/\s+/g, " ");

  if (typeof localVipVoteTracker !== "undefined" && localVipVoteTracker instanceof Map) {
    for (const k of Array.from(localVipVoteTracker.keys())) {
      const parts = k.split("|");
      if (parts[0] === targetDev || (normName && parts[1] === normName)) {
        localVipVoteTracker.delete(k);
      }
    }
  }

  if (appState && appState.voters && typeof appState.voters === "object") {
    const nextVoters = {};
    Object.entries(appState.voters).forEach(([k, v]) => {
      if (!v || typeof v !== "object") return;
      const owner = v.devId || k.split("#")[0];
      const vName = String(v.name || "").trim().toLowerCase().replace(/\s+/g, " ");
      const vUnit = String(v.unit || "").trim().toLowerCase().replace(/\s+/g, " ");
      const matchDev = owner === targetDev;
      const matchName = normName && vName === normName && (!normUnit || vUnit === normUnit);
      if (!matchDev && !matchName) {
        nextVoters[k] = v;
      }
    });
    appState.voters = nextVoters;
  }
}

async function verifyPinOnServer(pin) {
  try {
    const res = await fetch(APP_CONFIG.API_ENDPOINT, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "verify_pin", pin })
    });
    const rawText = await res.text();
    let data = {};
    try { data = JSON.parse(rawText); } catch (e) {}

    if (res.ok && data.ok) {
      sessionAdminPin = pin;
      sessionStorage.setItem(APP_CONFIG.SESSION_KEY_PIN, pin);
      return { ok: true };
    }
    return {
      ok: false,
      reason: res.status === 404 ? "API_NOT_FOUND" : (data.reason || `HTTP_${res.status}`),
      detail: data.error || rawText.slice(0, 140) || `HTTP ${res.status}`
    };
  } catch (err) {
    return { ok: false, reason: "NETWORK_ERROR", detail: err.message || "Gagal menghubungi /api/vote" };
  }
}

function applyServerState(data) {
  if (!data || !data.state) return;
  const isAdminNow = typeof isAdminUnlocked !== "undefined" && Boolean(isAdminUnlocked);
  const rawVoters = data.state.voters;
  const serverCandidates = Array.isArray(data.state.candidates) ? data.state.candidates : [];
  const hideAll = !isAdminNow && (Boolean(data.state.viewClosed) || Boolean(data.state.videosHidden));
  const tieIds = Array.isArray(data.state.tieCandidateIds) ? data.state.tieCandidateIds : [];

  appState = {
    status: data.state.status === "CLOSED" ? "CLOSED" : "OPEN",
    voterMode: data.state.voterMode === "PARTICIPANT_WITH_UNIT" ? "PARTICIPANT_WITH_UNIT" : "VIP_NO_UNIT",
    viewClosed: Boolean(data.state.viewClosed),
    videosHidden: Boolean(data.state.videosHidden),
    tieRevoteActive: Boolean(data.state.tieRevoteActive) && tieIds.length >= 2,
    tieCandidateIds: tieIds,
    candidates: hideAll ? [] : (serverCandidates.length > 0 ? serverCandidates : appState.candidates),
    voters: rawVoters && typeof rawVoters === "object" && !Array.isArray(rawVoters) ? rawVoters : {},
    resetCounts: (data.state.resetCounts && typeof data.state.resetCounts === "object") ? data.state.resetCounts : {},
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
    const rawText = await res.text();
    let data = {};
    try { data = JSON.parse(rawText); } catch (e) {}

    if (isMutationInFlight) return false;
    if (!res.ok) {
      lastServerError = data.error || data.reason || `HTTP ${res.status}: ${rawText.slice(0, 100)}`;
      return false;
    }
    if (data && data.ok && data.state) {
      applyServerState(data);
      lastServerError = data.warning || "";
      return !data.warning;
    }
  } catch (err) {
    lastServerError = err.message || "Koneksi terputus";
  }
  return false;
}

async function adminApiCall(action, payload = {}) {
  if (!sessionAdminPin) return { ok: false, reason: "NO_PIN", error: "Sesi admin terkunci. Silakan login ulang." };
  isMutationInFlight = true;
  try {
    const res = await fetch(APP_CONFIG.API_ENDPOINT, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action, pin: sessionAdminPin, payload })
    });
    const rawText = await res.text();
    let data = {};
    try { data = JSON.parse(rawText); } catch (e) {}

    if (res.ok && data && data.ok) {
      lastServerError = "";
      applyServerState(data);
      return { ok: true, data };
    }
    const errMsg = (data && (data.error || data.reason)) || `HTTP ${res.status}: ${rawText.slice(0, 140)}`;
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
async function toggleViewAccessOnServer() { return await adminApiCall("toggle_view_access", {}); }
async function toggleVideosHiddenOnServer() { return await adminApiCall("toggle_videos_hidden", {}); }
async function setTieRevoteOnServer(active, candidateIds = []) { return await adminApiCall("set_tie_revote", { active, candidateIds, idA: candidateIds[0] || "", idB: candidateIds[1] || "" }); }
async function addCandidateOnServer(title, team, url) { return await adminApiCall("add_candidate", { title, team, url }); }
async function deleteCandidateOnServer(id) { return await adminApiCall("delete_candidate", { id }); }

async function resetVotesOnServer() {
  const res = await adminApiCall("reset_votes", {});
  if (res.ok) {
    clearLocalVoteStateForIdentity("", "", "");
  }
  return res;
}

async function voidVoteOnServer(entryKey) {
  const targetVoter = (appState && appState.voters && appState.voters[entryKey]) || null;
  const res = await adminApiCall("void_vote", { entryKey });
  if (res.ok) {
    if (targetVoter) {
      clearLocalVoteStateForIdentity(targetVoter.name, targetVoter.unit, targetVoter.devId);
    } else if (entryKey.startsWith(getDeviceId())) {
      clearLocalVoteStateForIdentity("", "", getDeviceId());
    }
  }
  return res;
}

async function resetVoterVotesOnServer(entryKey) {
  const targetVoter = (appState && appState.voters && appState.voters[entryKey]) || null;
  const res = await adminApiCall("reset_voter_votes", { entryKey });
  if (res.ok) {
    if (targetVoter) {
      clearLocalVoteStateForIdentity(targetVoter.name, targetVoter.unit, targetVoter.devId);
    } else if (entryKey.startsWith(getDeviceId())) {
      clearLocalVoteStateForIdentity("", "", getDeviceId());
    }
  }
  return res;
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
    const rawText = await res.text();
    let data = {};
    try { data = JSON.parse(rawText); } catch (e) {}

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
      return { ok: false, reason: "ALREADY_VOTED", error: data.error };
    }
    return {
      ok: false,
      reason: (data && data.reason) || `HTTP_${res.status}`,
      error: (data && (data.error || data.reason)) || `HTTP ${res.status}: ${rawText.slice(0, 140)}`
    };
  } catch (err) {
    return { ok: false, reason: "NETWORK_ERROR", error: err.message || "Koneksi terputus" };
  } finally {
    isMutationInFlight = false;
  }
}
