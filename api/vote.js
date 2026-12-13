const DEFAULT_CANDIDATES = [
  {
    id: "vid_1",
    title: "1. Neon Nights KCU Serang (80s Remix)",
    team: "Tim Layanan & CSO",
    url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
    votes: 0
  },
  {
    id: "vid_2",
    title: "2. Mesin Waktu 1986: Teller Bergoyang",
    team: "Tim Operasional & Teller",
    url: "https://www.youtube.com/watch?v=3JZ_D3ELwOQ",
    votes: 0
  }
];

const REDIS_STATE_KEY = "bca_serang_voting_2026_state";
const failedPinAttempts = new Map();
const memorySessions = new Map();

function cleanEnvString(raw) {
  return String(raw || "").trim().replace(/^["']+|["']+$/g, "").trim();
}

function normalizeNpointUrl(raw) {
  let url = cleanEnvString(raw).replace(/\/+$/, "");
  if (!url) return "";
  if (!/^https?:\/\//i.test(url)) url = "https://" + url;
  const docsMatch = url.match(/npoint\.io\/docs\/([a-zA-Z0-9_-]+)/);
  if (docsMatch && docsMatch[1]) return `https://api.npoint.io/${docsMatch[1]}`;
  const webMatch = url.match(/^https?:\/\/(?:www\.)?npoint\.io\/([a-zA-Z0-9_-]+)$/);
  if (webMatch && webMatch[1]) return `https://api.npoint.io/${webMatch[1]}`;
  return url;
}

function normalizeFirebaseUrl(raw) {
  let url = cleanEnvString(raw).replace(/\/+$/, "");
  if (!url) return "";
  if (!/^https?:\/\//i.test(url)) url = "https://" + url;
  if (!url.endsWith(".json")) url = `${url}/bca_voting_2026.json`;
  return url;
}

function detectStorageConfig() {
  const redisUrl = cleanEnvString(process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL);
  const redisToken = cleanEnvString(process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN);
  if (redisUrl && redisToken) {
    return { type: "REDIS", url: redisUrl.replace(/\/+$/, ""), token: redisToken };
  }

  const fbRaw = cleanEnvString(process.env.FIREBASE_URL);
  const npRaw = cleanEnvString(process.env.NPOINT_URL);
  if (fbRaw || /firebaseio\.com|firebasedatabase\.app/i.test(npRaw)) {
    return { type: "FIREBASE", url: normalizeFirebaseUrl(fbRaw || npRaw) };
  }

  if (npRaw) {
    return {
      type: "NPOINT",
      url: normalizeNpointUrl(npRaw),
      apiKey: cleanEnvString(process.env.NPOINT_API_KEY)
    };
  }

  return { type: "NONE" };
}

function parseStatusAndMode(rawData) {
  const rawStatus = String((rawData && rawData.status) || "OPEN:VIP").toUpperCase();
  const isClosed = rawStatus.startsWith("CLOSED");
  let voterMode = "VIP_NO_UNIT";
  if (rawStatus.includes("PARTICIPANT") || (rawData && rawData.voterMode === "PARTICIPANT_WITH_UNIT")) {
    voterMode = "PARTICIPANT_WITH_UNIT";
  }
  return { status: isClosed ? "CLOSED" : "OPEN", voterMode };
}

function encodeCombinedStatus(status, voterMode) {
  const s = status === "CLOSED" ? "CLOSED" : "OPEN";
  const m = voterMode === "PARTICIPANT_WITH_UNIT" ? "PARTICIPANT" : "VIP";
  return `${s}:${m}`;
}

function votersToObject(raw) {
  if (!raw) return {};
  if (Array.isArray(raw)) {
    const obj = {};
    raw.forEach((item, i) => {
      if (item && typeof item === "object") {
        const key = item.devId || `LEGACY_${i}`;
        obj[key] = item;
      }
    });
    return obj;
  }
  return typeof raw === "object" ? { ...raw } : {};
}

async function parseRequestBody(req) {
  if (req.body !== undefined && req.body !== null) {
    if (typeof req.body === "object" && !Buffer.isBuffer(req.body)) return req.body;
    if (typeof req.body === "string") return req.body.trim() ? JSON.parse(req.body) : {};
    if (Buffer.isBuffer(req.body)) {
      const s = req.body.toString("utf8").trim();
      return s ? JSON.parse(s) : {};
    }
  }
  if (req && typeof req[Symbol.asyncIterator] === "function") {
    const chunks = [];
    for await (const chunk of req) {
      chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
    }
    const raw = Buffer.concat(chunks).toString("utf8").trim();
    return raw ? JSON.parse(raw) : {};
  }
  return {};
}

async function loadStateFromDb(storage) {
  if (storage.type === "REDIS") {
    const res = await fetch(storage.url, {
      method: "POST",
      headers: {
        "Authorization": `Bearer ${storage.token}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify(["GET", REDIS_STATE_KEY]),
      cache: "no-store"
    });
    if (!res.ok) {
      return { ok: false, error: `Gagal baca Upstash Redis (HTTP ${res.status})` };
    }
    const payload = await res.json().catch(() => ({}));
    if (!payload || !payload.result) return { ok: true, data: null };
    try {
      return { ok: true, data: JSON.parse(payload.result) };
    } catch (e) {
      return { ok: true, data: null };
    }
  }

  if (storage.type === "FIREBASE") {
    const res = await fetch(`${storage.url}?t=${Date.now()}`, { cache: "no-store" });
    if (!res.ok) {
      return { ok: false, error: `Gagal baca Firebase DB (HTTP ${res.status}). Pastikan Rules read/write = true.` };
    }
    const data = await res.json().catch(() => null);
    return { ok: true, data };
  }

  if (storage.type === "NPOINT") {
    const res = await fetch(`${storage.url}?t=${Date.now()}`, { cache: "no-store" });
    if (!res.ok) {
      return { ok: false, error: `Gagal baca npoint.io (HTTP ${res.status})` };
    }
    const data = await res.json().catch(() => null);
    return { ok: true, data };
  }

  return { ok: false, error: "Database belum dikonfigurasi di Vercel Environment Variables." };
}

async function saveStateToDb(storage, internalState, preferArrayVoters = false) {
  const votersObj = votersToObject(internalState.voters);
  const votersArr = Object.entries(votersObj).map(([devId, info]) => ({ devId, ...info }));
  const combinedStatus = encodeCombinedStatus(internalState.status, internalState.voterMode);

  const doc = {
    status: combinedStatus,
    candidates: Array.isArray(internalState.candidates) ? internalState.candidates : [],
    voters: preferArrayVoters ? votersArr : votersObj,
    recentLogs: Array.isArray(internalState.recentLogs) ? internalState.recentLogs : []
  };

  if (storage.type === "REDIS") {
    const res = await fetch(storage.url, {
      method: "POST",
      headers: {
        "Authorization": `Bearer ${storage.token}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify(["SET", REDIS_STATE_KEY, JSON.stringify(doc)])
    });
    if (!res.ok) {
      const txt = await res.text().catch(() => "");
      return { ok: false, detail: `Upstash Redis gagal simpan (HTTP ${res.status}: ${txt.slice(0, 100)})` };
    }
    return { ok: true };
  }

  if (storage.type === "FIREBASE") {
    const res = await fetch(storage.url, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(doc)
    });
    if (!res.ok) {
      const txt = await res.text().catch(() => "");
      return { ok: false, detail: `Firebase gagal simpan (HTTP ${res.status}: ${txt.slice(0, 100)}). Cek Rules Firebase.` };
    }
    return { ok: true };
  }

  if (storage.type === "NPOINT") {
    const headers = { "Content-Type": "application/json", "Accept": "application/json" };
    if (storage.apiKey) headers["Authorization"] = `Bearer ${storage.apiKey}`;
    const res = await fetch(storage.url, {
      method: "POST",
      headers,
      body: JSON.stringify(doc)
    });
    if (!res.ok) {
      return {
        ok: false,
        detail: `npoint.io menolak simpan (HTTP ${res.status}). Gunakan Upstash Redis di Vercel Storage atau Firebase Realtime Database.`
      };
    }
    return { ok: true };
  }

  return { ok: false, detail: "Database belum dikonfigurasi di Vercel." };
}

function maskTrailingClue(str) {
  const clean = String(str || "").trim();
  if (!clean) return "***";
  if (clean.length <= 2) return "*" + clean.slice(-1);
  return "*".repeat(clean.length - 2) + clean.slice(-2);
}

function createInitialState() {
  return {
    status: "OPEN",
    voterMode: "VIP_NO_UNIT",
    candidates: DEFAULT_CANDIDATES,
    voters: {},
    recentLogs: []
  };
}

function trackActiveSessions(currentSid) {
  const now = Date.now();
  for (const [sid, ts] of memorySessions.entries()) {
    if (now - ts > 25000) memorySessions.delete(sid);
  }
  if (currentSid) memorySessions.set(String(currentSid).slice(0, 64), now);
  return Math.max(1, memorySessions.size);
}

function sanitizeStateForClient(state, isAdmin) {
  return {
    status: state.status === "CLOSED" ? "CLOSED" : "OPEN",
    voterMode: state.voterMode === "PARTICIPANT_WITH_UNIT" ? "PARTICIPANT_WITH_UNIT" : "VIP_NO_UNIT",
    candidates: Array.isArray(state.candidates) ? state.candidates : [],
    voters: isAdmin ? votersToObject(state.voters) : {},
    recentLogs: Array.isArray(state.recentLogs) ? state.recentLogs : []
  };
}

module.exports = async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate, proxy-revalidate");
  res.setHeader("Pragma", "no-cache");
  res.setHeader("Expires", "0");

  const storage = detectStorageConfig();
  const adminPin = cleanEnvString(process.env.ADMIN_PIN) || "2026";
  const clientIp = String(req.headers["x-forwarded-for"] || "unknown").split(",")[0].trim();

  try {
    if (req.method === "POST") {
      let body = {};
      try {
        body = await parseRequestBody(req);
      } catch (e) {
        return res.status(400).json({ ok: false, reason: "INVALID_JSON", error: "Format JSON tidak valid" });
      }

      const { action, pin, payload } = body || {};
      const isAdminPinValid = cleanEnvString(pin) === adminPin;

      if (action === "verify_pin") {
        const record = failedPinAttempts.get(clientIp) || { count: 0, lockUntil: 0 };
        if (Date.now() < record.lockUntil) return res.status(429).json({ ok: false, reason: "LOCKED_TEMP", error: "Terlalu banyak percobaan salah." });
        if (isAdminPinValid) {
          failedPinAttempts.delete(clientIp);
          return res.status(200).json({ ok: true });
        }
        record.count += 1;
        if (record.count >= 5) {
          record.lockUntil = Date.now() + 60000;
          record.count = 0;
        }
        failedPinAttempts.set(clientIp, record);
        return res.status(401).json({ ok: false, reason: "INVALID_PIN", error: "PIN Admin tidak cocok." });
      }

      if (storage.type === "NONE") {
        return res.status(500).json({ ok: false, reason: "MISSING_DB", error: "Database belum diatur di Vercel." });
      }

      const loaded = await loadStateFromDb(storage);
      if (!loaded.ok) {
        return res.status(502).json({ ok: false, reason: "DB_UNREACHABLE", error: loaded.error });
      }

      const rawData = loaded.data;
      const preferArrayVoters = Boolean(rawData && Array.isArray(rawData.voters));
      const now = Date.now();
      const parsedMeta = parseStatusAndMode(rawData);
      const state = rawData && Array.isArray(rawData.candidates)
        ? {
            status: parsedMeta.status,
            voterMode: parsedMeta.voterMode,
            candidates: rawData.candidates,
            voters: votersToObject(rawData.voters),
            recentLogs: Array.isArray(rawData.recentLogs) ? rawData.recentLogs : []
          }
        : createInitialState();

      if (action === "vote") {
        const { devId, name, unit, candidateId } = payload || {};
        const cleanDevId = String(devId || "").trim().slice(0, 80);
        const cleanName = String(name || "").trim().slice(0, 60);
        const isVipMode = state.voterMode !== "PARTICIPANT_WITH_UNIT";
        const cleanUnit = isVipMode ? "Jajaran Atasan / VIP" : String(unit || "").trim().slice(0, 40);

        if (state.status === "CLOSED") return res.status(403).json({ ok: false, reason: "CLOSED", error: "Voting sedang ditutup panitia." });
        if (!cleanDevId || !candidateId) return res.status(400).json({ ok: false, reason: "BAD_REQUEST", error: "ID perangkat/kandidat kosong." });
        if (!cleanName || (!isVipMode && (!cleanUnit || cleanUnit === "-"))) {
          return res.status(400).json({ ok: false, reason: "MISSING_IDENTITY", error: "Identitas pemilih belum lengkap." });
        }
        if (state.voters[cleanDevId]) {
          return res.status(409).json({ ok: false, reason: "ALREADY_VOTED", votedId: state.voters[cleanDevId].candidateId });
        }

        const target = state.candidates.find(c => c.id === candidateId);
        if (!target) return res.status(404).json({ ok: false, reason: "NOT_FOUND", error: "Video tidak ditemukan." });

        target.votes = (Number(target.votes) || 0) + 1;
        state.voters[cleanDevId] = {
          name: cleanName,
          unit: cleanUnit,
          role: isVipMode ? "VIP" : "PARTICIPANT",
          candidateId,
          ts: now
        };

        const logMsg = `${maskTrailingClue(cleanName)} (${isVipMode ? "VIP" : maskTrailingClue(cleanUnit)}) telah memberikan suara rahasia! 🤫`;
        state.recentLogs = [{ id: "LOG_" + now, text: logMsg }, ...state.recentLogs].slice(0, 15);

        const saveRes = await saveStateToDb(storage, state, preferArrayVoters);
        if (!saveRes.ok) return res.status(502).json({ ok: false, reason: "DB_SAVE_FAILED", error: saveRes.detail });

        return res.status(200).json({
          ok: true,
          state: sanitizeStateForClient(state, isAdminPinValid),
          myVote: state.voters[cleanDevId],
          logMsg,
          onlineCount: trackActiveSessions(null)
        });
      }

      if (!isAdminPinValid) return res.status(401).json({ ok: false, reason: "INVALID_PIN", error: "PIN Admin tidak valid." });

      if (action === "toggle_voting") {
        state.status = state.status === "CLOSED" ? "OPEN" : "CLOSED";
        const saveRes = await saveStateToDb(storage, state, preferArrayVoters);
        if (!saveRes.ok) return res.status(502).json({ ok: false, reason: "DB_SAVE_FAILED", error: saveRes.detail });
        return res.status(200).json({ ok: true, state: sanitizeStateForClient(state, true), onlineCount: trackActiveSessions(null) });
      }

      if (action === "set_voter_mode") {
        const nextMode = payload && payload.voterMode;
        if (nextMode !== "VIP_NO_UNIT" && nextMode !== "PARTICIPANT_WITH_UNIT") {
          return res.status(400).json({ ok: false, reason: "INVALID_MODE", error: "Mode sesi tidak valid." });
        }
        state.voterMode = nextMode;
        const saveRes = await saveStateToDb(storage, state, preferArrayVoters);
        if (!saveRes.ok) return res.status(502).json({ ok: false, reason: "DB_SAVE_FAILED", error: saveRes.detail });
        return res.status(200).json({ ok: true, state: sanitizeStateForClient(state, true), onlineCount: trackActiveSessions(null) });
      }

      if (action === "add_candidate") {
        const title = String((payload && payload.title) || "").trim().slice(0, 90);
        const team = String((payload && payload.team) || "Tim BCA Serang").trim().slice(0, 60);
        const url = String((payload && payload.url) || "").trim().slice(0, 300);
        if (!title || !url) return res.status(400).json({ ok: false, reason: "BAD_REQUEST", error: "Judul dan URL wajib diisi." });
        state.candidates.push({ id: "vid_" + now, title, team, url, votes: 0 });
        const saveRes = await saveStateToDb(storage, state, preferArrayVoters);
        if (!saveRes.ok) return res.status(502).json({ ok: false, reason: "DB_SAVE_FAILED", error: saveRes.detail });
        return res.status(200).json({ ok: true, state: sanitizeStateForClient(state, true), onlineCount: trackActiveSessions(null) });
      }

      if (action === "delete_candidate") {
        const targetId = String((payload && payload.id) || "").trim();
        state.candidates = state.candidates.filter(c => c.id !== targetId);
        const saveRes = await saveStateToDb(storage, state, preferArrayVoters);
        if (!saveRes.ok) return res.status(502).json({ ok: false, reason: "DB_SAVE_FAILED", error: saveRes.detail });
        return res.status(200).json({ ok: true, state: sanitizeStateForClient(state, true), onlineCount: trackActiveSessions(null) });
      }

      if (action === "void_vote") {
        const targetDevId = String((payload && payload.devId) || "").trim();
        if (!targetDevId || !state.voters[targetDevId]) {
          return res.status(404).json({ ok: false, reason: "VOTER_NOT_FOUND", error: "Data pemilih tidak ditemukan." });
        }
        const removed = state.voters[targetDevId];
        const targetCand = state.candidates.find(c => c.id === removed.candidateId);
        if (targetCand && Number(targetCand.votes) > 0) targetCand.votes = Number(targetCand.votes) - 1;
        delete state.voters[targetDevId];
        const saveRes = await saveStateToDb(storage, state, preferArrayVoters);
        if (!saveRes.ok) return res.status(502).json({ ok: false, reason: "DB_SAVE_FAILED", error: saveRes.detail });
        return res.status(200).json({ ok: true, state: sanitizeStateForClient(state, true), onlineCount: trackActiveSessions(null) });
      }

      if (action === "reset_votes") {
        state.candidates.forEach(c => (c.votes = 0));
        state.voters = {};
        state.recentLogs = [];
        const saveRes = await saveStateToDb(storage, state, preferArrayVoters);
        if (!saveRes.ok) return res.status(502).json({ ok: false, reason: "DB_SAVE_FAILED", error: saveRes.detail });
        return res.status(200).json({ ok: true, state: sanitizeStateForClient(state, true), onlineCount: trackActiveSessions(null) });
      }

      if (action === "simulate_vote") {
        if (!state.candidates || state.candidates.length === 0) {
          return res.status(400).json({ ok: false, reason: "NO_CANDIDATES", error: "Belum ada kandidat video." });
        }
        const isVipMode = state.voterMode !== "PARTICIPANT_WITH_UNIT";
        const pool = isVipMode
          ? [
              { name: "Bapak Hendra Kusuma", unit: "Jajaran Atasan / VIP" },
              { name: "Ibu Ratna Dewi", unit: "Jajaran Atasan / VIP" },
              { name: "Bapak Agus Salim", unit: "Jajaran Atasan / VIP" }
            ]
          : [
              { name: "Rina Wijaya", unit: "CSO" },
              { name: "Dimas Pratama", unit: "Kredit" },
              { name: "Sari Indah", unit: "Teller" },
              { name: "Budi Santoso", unit: "Operasional" },
              { name: "Nadia Putri", unit: "Prioritas" }
            ];
        const pick = state.candidates[Math.floor(Math.random() * state.candidates.length)];
        const who = pool[Math.floor(Math.random() * pool.length)];
        const simDevId = "SIM_" + now + "_" + Math.random().toString(36).substring(2, 6).toUpperCase();

        pick.votes = (Number(pick.votes) || 0) + 1;
        state.voters[simDevId] = {
          name: who.name,
          unit: who.unit,
          role: isVipMode ? "VIP" : "PARTICIPANT",
          candidateId: pick.id,
          ts: now
        };

        const logMsg = `${maskTrailingClue(who.name)} (${isVipMode ? "VIP" : maskTrailingClue(who.unit)}) telah memberikan suara rahasia! 🤫`;
        state.recentLogs = [{ id: "LOG_" + now, text: logMsg }, ...state.recentLogs].slice(0, 15);

        const saveRes = await saveStateToDb(storage, state, preferArrayVoters);
        if (!saveRes.ok) return res.status(502).json({ ok: false, reason: "DB_SAVE_FAILED", error: saveRes.detail });
        return res.status(200).json({ ok: true, state: sanitizeStateForClient(state, true), logMsg, onlineCount: trackActiveSessions(null) });
      }

      return res.status(400).json({ ok: false, reason: "UNKNOWN_ACTION", error: "Aksi tidak dikenali." });
    }

    if (req.method === "GET") {
      if (storage.type === "NONE") {
        return res.status(500).json({ ok: false, reason: "MISSING_DB", error: "Database belum diatur di Vercel" });
      }

      const sid = (req.query && req.query.sid) || "";
      const devId = (req.query && req.query.devId) || "";
      const reqPin = cleanEnvString((req.query && req.query.pin) || "");
      const isAdmin = reqPin !== "" && reqPin === adminPin;
      const onlineCount = trackActiveSessions(sid);

      const loaded = await loadStateFromDb(storage);
      if (!loaded.ok) return res.status(502).json({ ok: false, reason: "DB_UNREACHABLE", error: loaded.error });

      const data = loaded.data;
      if (!data || !Array.isArray(data.candidates)) {
        const initState = createInitialState();
        const initSave = await saveStateToDb(storage, initState, false);
        return res.status(200).json({
          ok: true,
          state: sanitizeStateForClient(initState, isAdmin),
          myVote: null,
          onlineCount,
          warning: initSave.ok ? "" : initSave.detail
        });
      }

      const parsedMeta = parseStatusAndMode(data);
      const normalizedState = {
        status: parsedMeta.status,
        voterMode: parsedMeta.voterMode,
        candidates: data.candidates,
        voters: votersToObject(data.voters),
        recentLogs: Array.isArray(data.recentLogs) ? data.recentLogs : []
      };
      const myVote = devId && normalizedState.voters[devId] ? normalizedState.voters[devId] : null;
      return res.status(200).json({ ok: true, state: sanitizeStateForClient(normalizedState, isAdmin), myVote, onlineCount, warning: "" });
    }

    return res.status(405).json({ ok: false, error: "Method Not Allowed" });
  } catch (err) {
    return res.status(500).json({ ok: false, reason: "SERVER_EXCEPTION", error: err.message || "Internal Server Error" });
  }
};
