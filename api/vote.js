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

const TABLE_NAME = "voting_state";
const ROW_ID = "main_2026";
const failedPinAttempts = new Map();
const memorySessions = new Map();

function cleanEnvString(raw) {
  return String(raw || "").trim().replace(/^["']+|["']+$/g, "").trim();
}

function normalizeSupabaseUrl(raw) {
  let url = cleanEnvString(raw).replace(/\/+$/, "");
  if (!url) return "";
  if (!/^https?:\/\//i.test(url)) url = "https://" + url;
  url = url.replace(/\/rest\/v1.*$/i, "");
  return url;
}

function getSupabaseConfig() {
  const url = normalizeSupabaseUrl(
    process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL
  );
  const key = cleanEnvString(
    process.env.SUPABASE_SERVICE_ROLE_KEY ||
    process.env.SUPABASE_SECRET_KEY ||
    process.env.SUPABASE_KEY ||
    process.env.SUPABASE_ANON_KEY ||
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY
  );
  return { url, key };
}

function buildSupabaseHeaders(key, extra = {}) {
  const cleanKey = cleanEnvString(key);
  const headers = {
    "apikey": cleanKey,
    "Accept": "application/json",
    ...extra
  };
  // Kunci format baru Supabase (sb_secret_... / sb_publishable_...) bukan JWT.
  // Header Authorization: Bearer hanya boleh dikirim jika kunci berawalan eyJ...
  if (cleanKey.startsWith("eyJ")) {
    headers["Authorization"] = `Bearer ${cleanKey}`;
  }
  return headers;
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

async function loadStateFromSupabase(sb) {
  const endpoint = `${sb.url}/rest/v1/${TABLE_NAME}?id=eq.${ROW_ID}&select=state`;
  const res = await fetch(endpoint, {
    method: "GET",
    headers: buildSupabaseHeaders(sb.key),
    cache: "no-store"
  });

  if (!res.ok) {
    const txt = await res.text().catch(() => "");
    if (res.status === 404 || txt.includes("42P01") || txt.includes("does not exist")) {
      return { ok: false, error: "Tabel 'voting_state' belum dibuat di Supabase SQL Editor." };
    }
    if (res.status === 401 || res.status === 403) {
      return {
        ok: false,
        error: `Supabase menolak akses (HTTP ${res.status}: ${txt.slice(0, 100)}). Cek SUPABASE_URL & SUPABASE_SERVICE_ROLE_KEY di Vercel.`
      };
    }
    return { ok: false, error: `Gagal baca Supabase (HTTP ${res.status}: ${txt.slice(0, 120)})` };
  }

  const rows = await res.json().catch(() => []);
  if (Array.isArray(rows) && rows.length > 0 && rows[0] && rows[0].state) {
    return { ok: true, data: rows[0].state };
  }
  return { ok: true, data: null };
}

async function saveStateToSupabase(sb, internalState) {
  const doc = {
    status: encodeCombinedStatus(internalState.status, internalState.voterMode),
    candidates: Array.isArray(internalState.candidates) ? internalState.candidates : [],
    voters: votersToObject(internalState.voters),
    recentLogs: Array.isArray(internalState.recentLogs) ? internalState.recentLogs : []
  };

  const endpoint = `${sb.url}/rest/v1/${TABLE_NAME}?on_conflict=id`;
  const res = await fetch(endpoint, {
    method: "POST",
    headers: buildSupabaseHeaders(sb.key, {
      "Content-Type": "application/json",
      "Prefer": "resolution=merge-duplicates,return=representation"
    }),
    body: JSON.stringify({
      id: ROW_ID,
      state: doc,
      updated_at: new Date().toISOString()
    })
  });

  if (!res.ok) {
    const txt = await res.text().catch(() => "");
    if (res.status === 401 || res.status === 403 || txt.includes("42501")) {
      return {
        ok: false,
        detail: `Supabase menolak simpan (HTTP ${res.status}: ${txt.slice(0, 100)}). Pastikan key Supabase benar & RLS sudah diizinkan.`
      };
    }
    return { ok: false, detail: `Supabase gagal simpan (HTTP ${res.status}: ${txt.slice(0, 120)})` };
  }

  return { ok: true };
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

  const sb = getSupabaseConfig();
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

      if (!sb.url || !sb.key) {
        return res.status(500).json({
          ok: false,
          reason: "MISSING_SUPABASE",
          error: "SUPABASE_URL atau SUPABASE_SERVICE_ROLE_KEY belum diatur di Vercel."
        });
      }

      const loaded = await loadStateFromSupabase(sb);
      if (!loaded.ok) {
        return res.status(502).json({ ok: false, reason: "DB_UNREACHABLE", error: loaded.error });
      }

      const rawData = loaded.data;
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

        const saveRes = await saveStateToSupabase(sb, state);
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
        const saveRes = await saveStateToSupabase(sb, state);
        if (!saveRes.ok) return res.status(502).json({ ok: false, reason: "DB_SAVE_FAILED", error: saveRes.detail });
        return res.status(200).json({ ok: true, state: sanitizeStateForClient(state, true), onlineCount: trackActiveSessions(null) });
      }

      if (action === "set_voter_mode") {
        const nextMode = payload && payload.voterMode;
        if (nextMode !== "VIP_NO_UNIT" && nextMode !== "PARTICIPANT_WITH_UNIT") {
          return res.status(400).json({ ok: false, reason: "INVALID_MODE", error: "Mode sesi tidak valid." });
        }
        state.voterMode = nextMode;
        const saveRes = await saveStateToSupabase(sb, state);
        if (!saveRes.ok) return res.status(502).json({ ok: false, reason: "DB_SAVE_FAILED", error: saveRes.detail });
        return res.status(200).json({ ok: true, state: sanitizeStateForClient(state, true), onlineCount: trackActiveSessions(null) });
      }

      if (action === "add_candidate") {
        const title = String((payload && payload.title) || "").trim().slice(0, 90);
        const team = String((payload && payload.team) || "Tim BCA Serang").trim().slice(0, 60);
        const url = String((payload && payload.url) || "").trim().slice(0, 300);
        if (!title || !url) return res.status(400).json({ ok: false, reason: "BAD_REQUEST", error: "Judul dan URL wajib diisi." });
        state.candidates.push({ id: "vid_" + now, title, team, url, votes: 0 });
        const saveRes = await saveStateToSupabase(sb, state);
        if (!saveRes.ok) return res.status(502).json({ ok: false, reason: "DB_SAVE_FAILED", error: saveRes.detail });
        return res.status(200).json({ ok: true, state: sanitizeStateForClient(state, true), onlineCount: trackActiveSessions(null) });
      }

      if (action === "delete_candidate") {
        const targetId = String((payload && payload.id) || "").trim();
        state.candidates = state.candidates.filter(c => c.id !== targetId);
        const saveRes = await saveStateToSupabase(sb, state);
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
        const saveRes = await saveStateToSupabase(sb, state);
        if (!saveRes.ok) return res.status(502).json({ ok: false, reason: "DB_SAVE_FAILED", error: saveRes.detail });
        return res.status(200).json({ ok: true, state: sanitizeStateForClient(state, true), onlineCount: trackActiveSessions(null) });
      }

      if (action === "reset_votes") {
        state.candidates.forEach(c => (c.votes = 0));
        state.voters = {};
        state.recentLogs = [];
        const saveRes = await saveStateToSupabase(sb, state);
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

        const saveRes = await saveStateToSupabase(sb, state);
        if (!saveRes.ok) return res.status(502).json({ ok: false, reason: "DB_SAVE_FAILED", error: saveRes.detail });
        return res.status(200).json({ ok: true, state: sanitizeStateForClient(state, true), logMsg, onlineCount: trackActiveSessions(null) });
      }

      return res.status(400).json({ ok: false, reason: "UNKNOWN_ACTION", error: "Aksi tidak dikenali." });
    }

    if (req.method === "GET") {
      if (!sb.url || !sb.key) {
        return res.status(500).json({ ok: false, reason: "MISSING_SUPABASE", error: "SUPABASE_URL atau SUPABASE_SERVICE_ROLE_KEY belum diatur di Vercel." });
      }

      const sid = (req.query && req.query.sid) || "";
      const devId = (req.query && req.query.devId) || "";
      const reqPin = cleanEnvString((req.query && req.query.pin) || "");
      const isAdmin = reqPin !== "" && reqPin === adminPin;
      const onlineCount = trackActiveSessions(sid);

      const loaded = await loadStateFromSupabase(sb);
      if (!loaded.ok) return res.status(502).json({ ok: false, reason: "DB_UNREACHABLE", error: loaded.error });

      const data = loaded.data;
      if (!data || !Array.isArray(data.candidates)) {
        const initState = createInitialState();
        const initSave = await saveStateToSupabase(sb, initState);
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
