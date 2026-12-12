/* ============================================================================
   BACKEND MODULE — BCA Year-End Celebration 2026 (Live Video Voting)
   Mendukung npoint.io (10 detik jadi) dan Firebase Realtime Database.
   ============================================================================ */

const APP_CONFIG = {
  // Tempel URL npoint.io kamu di sini (Contoh: "https://api.npoint.io/7b8c9d0e1f2a3b4c5d6e")
  DEFAULT_DB_URL: "https://api.npoint.io/b4d82bd8866f1cfb0c01",
  ADMIN_PIN: "2026",
  STORAGE_KEY_STATE: "bca_2026_retro_state_v1",
  STORAGE_KEY_VOTED: "bca_2026_my_voted_id",
  STORAGE_KEY_DEV: "bca_2026_device_id",
  STORAGE_KEY_DB: "bca_2026_cloud_db_url"
};

let appState = {
  status: "OPEN",
  candidates: [
    {
      id: "vid_1",
      title: "1. Neon Nights KCU Serang (80s Remix)",
      team: "Tim Layanan & CSO",
      url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
      votes: 18
    },
    {
      id: "vid_2",
      title: "2. Mesin Waktu 1986: Teller Bergoyang",
      team: "Tim Operasional & Teller",
      url: "https://www.youtube.com/watch?v=3JZ_D3ELwOQ",
      votes: 24
    },
    {
      id: "vid_3",
      title: "3. Retro Hustle Kredit & Marketing",
      team: "Tim Kredit & AO",
      url: "https://www.youtube.com/watch?v=L_jWHffIx5E",
      votes: 15
    },
    {
      id: "vid_4",
      title: "4. Synthwave Back Office Squad",
      team: "Tim Support & Prioritas",
      url: "https://www.youtube.com/watch?v=fJ9rUzIMcZQ",
      votes: 21
    }
  ],
  voters: {},
  recentLogs: []
};

let activeDbUrl = "";
let lastSeenLogId = "";

function getDeviceId() {
  let id = localStorage.getItem(APP_CONFIG.STORAGE_KEY_DEV);
  if (!id) {
    id = "DEV_" + Date.now() + "_" + Math.random().toString(36).substring(2, 8).toUpperCase();
    localStorage.setItem(APP_CONFIG.STORAGE_KEY_DEV, id);
  }
  return id;
}

function resolveDbUrl() {
  const params = new URLSearchParams(window.location.search);
  const urlParamDb = params.get("db");
  if (urlParamDb) {
    const clean = urlParamDb.replace(/\/+$/, "");
    localStorage.setItem(APP_CONFIG.STORAGE_KEY_DB, clean);
    return clean;
  }
  const saved = localStorage.getItem(APP_CONFIG.STORAGE_KEY_DB);
  if (saved) return saved.replace(/\/+$/, "");
  if (APP_CONFIG.DEFAULT_DB_URL) {
    return APP_CONFIG.DEFAULT_DB_URL.replace(/\/+$/, "");
  }
  return "";
}

function isNpointUrl(url) {
  return String(url || "").includes("npoint.io");
}

async function pullFromCloud() {
  if (!activeDbUrl) return false;
  try {
    const endpoint = isNpointUrl(activeDbUrl)
      ? `${activeDbUrl}?t=${Date.now()}`
      : `${activeDbUrl}/bca_voting_2026.json?t=${Date.now()}`;

    const res = await fetch(endpoint);
    if (!res.ok) return false;
    const data = await res.json();

    if (data && Array.isArray(data.candidates)) {
      appState = {
        status: data.status || "OPEN",
        candidates: data.candidates,
        voters: data.voters || {},
        recentLogs: Array.isArray(data.recentLogs) ? data.recentLogs : []
      };
      localStorage.setItem(APP_CONFIG.STORAGE_KEY_STATE, JSON.stringify(appState));
      return true;
    } else if (data === null || (typeof data === "object" && !data.candidates)) {
      await pushToCloud();
      return true;
    }
  } catch (err) {
    console.warn("Cloud sync retry:", err);
  }
  return false;
}

async function pushToCloud() {
  localStorage.setItem(APP_CONFIG.STORAGE_KEY_STATE, JSON.stringify(appState));
  if (!activeDbUrl) return;
  try {
    const endpoint = isNpointUrl(activeDbUrl)
      ? activeDbUrl
      : `${activeDbUrl}/bca_voting_2026.json`;

    const method = isNpointUrl(activeDbUrl) ? "POST" : "PUT";

    await fetch(endpoint, {
      method: method,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(appState)
    });
  } catch (err) {
    console.error("Cloud push error:", err);
  }
}

async function submitVoteToBackend(name, unit, candidateId) {
  if (activeDbUrl) {
    await pullFromCloud();
  }

  const devId = getDeviceId();
  if (appState.voters && appState.voters[devId]) {
    localStorage.setItem(APP_CONFIG.STORAGE_KEY_VOTED, appState.voters[devId].candidateId);
    return { ok: false, reason: "ALREADY_VOTED" };
  }

  const target = appState.candidates.find(c => c.id === candidateId);
  if (!target) return { ok: false, reason: "NOT_FOUND" };

  target.votes = (Number(target.votes) || 0) + 1;
  appState.voters[devId] = { name, unit, candidateId, ts: Date.now() };

  const logMsg = `${name} (${unit}) memilih "${target.title}"`;
  const logEntry = { id: "LOG_" + Date.now(), text: logMsg };
  appState.recentLogs = [logEntry, ...(appState.recentLogs || [])].slice(0, 15);
  lastSeenLogId = logEntry.id;

  localStorage.setItem(APP_CONFIG.STORAGE_KEY_VOTED, candidateId);
  await pushToCloud();

  return { ok: true, logMsg };
}

async function simulateVoteInBackend() {
  if (appState.candidates.length === 0) return null;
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
