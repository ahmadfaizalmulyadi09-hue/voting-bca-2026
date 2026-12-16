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
  if (cleanKey.startsWith("eyJ")) {
    headers["Authorization"] = `Bearer ${cleanKey}`;
  }
  return headers;
}

function parseDeviceInfo(uaRaw) {
  const ua = String(uaRaw || "").trim();
  if (!ua) return "Tidak Diketahui";

  if (/curl|python|node-fetch|axios|wget|postman|insomnia|bot|spider|headless/i.test(ua)) {
    return "Script / Bot";
  }

  let device = "Perangkat Lain";
  if (/iPhone/i.test(ua)) device = "iPhone";
  else if (/iPad/i.test(ua)) device = "iPad";
  else if (/Android/i.test(ua)) device = /Mobile/i.test(ua) ? "Android" : "Android Tablet";
  else if (/Windows/i.test(ua)) device = "Windows (PC)";
  else if (/Macintosh|Mac OS X/i.test(ua)) device = "Mac (PC)";
  else if (/CrOS/i.test(ua)) device = "Chromebook";
  else if (/Linux/i.test(ua)) device = "Linux (PC)";

  let browser = "Browser";
  if (/SamsungBrowser/i.test(ua)) browser = "Samsung Internet";
  else if (/EdgA|EdgiOS|Edg\//i.test(ua)) browser = "Edge";
  else if (/OPR\/|OPiOS|Opera/i.test(ua)) browser = "Opera";
  else if (/FxiOS|Firefox\//i.test(ua)) browser = "Firefox";
  else if (/CriOS|Chrome\//i.test(ua)) browser = /; wv\)/i.test(ua) ? "In-App WebView" : "Chrome";
  else if (/Safari\//i.test(ua) && !/Chrome|CriOS|Android/i.test(ua)) browser = "Safari";

  return `${device} • ${browser}`.slice(0, 60);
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

function normalizeLoadedState(rawData) {
  const parsedMeta = parseStatusAndMode(rawData);
  const tieIds = Array.isArray(rawData && rawData.tieCandidateIds)
    ? rawData.tieCandidateIds.map(x => String(x || "").trim()).filter(Boolean).slice(0, 2)
    : [];
  return {
    status: parsedMeta.status,
    voterMode: parsedMeta.voterMode,
    viewClosed: Boolean(rawData && rawData.viewClosed),
    videosHidden: Boolean(rawData && rawData.videosHidden),
    tieRevoteActive: Boolean(rawData && rawData.tieRevoteActive) && tieIds.length === 2,
    tieCandidateIds: tieIds,
    candidates: Array.isArray(rawData && rawData.candidates) ? rawData.candidates : DEFAULT_CANDIDATES,
    voters: votersToObject(rawData && rawData.voters),
    resetCounts: (rawData && rawData.resetCounts && typeof rawData.resetCounts === "object") ? { ...rawData.resetCounts } : {},
    recentLogs: Array.isArray(rawData && rawData.recentLogs) ? rawData.recentLogs : []
  };
}

function buildDefaultDbDoc() {
  return {
    status: "OPEN:VIP",
    viewClosed: false,
    videosHidden: false,
    tieRevoteActive: false,
    tieCandidateIds: [],
    candidates: DEFAULT_CANDIDATES,
    voters: {},
    resetCounts: {},
    recentLogs: []
  };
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

async function callSupabaseRpc(sb, fnName, params) {
  const endpoint = `${sb.url}/rest/v1/rpc/${fnName}`;
  const res = await fetch(endpoint, {
    method: "POST",
    headers: buildSupabaseHeaders(sb.key, { "Content-Type": "application/json" }),
    body: JSON.stringify(params || {})
  });
  const txt = await res.text().catch(() => "");
  let parsed = null;
  try { parsed = txt ? JSON.parse(txt) : null; } catch (e) {}

  if (!res.ok) {
    return {
      ok: false,
      status: res.status,
      error: (parsed && (parsed.message || parsed.error)) || txt.slice(0, 140) || `HTTP ${res.status}`
    };
  }
  return { ok: true, data: parsed };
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
    viewClosed: Boolean(internalState.viewClosed),
    videosHidden: Boolean(internalState.videosHidden),
    tieRevoteActive: Boolean(internalState.tieRevoteActive),
    tieCandidateIds: Array.isArray(internalState.tieCandidateIds) ? internalState.tieCandidateIds : [],
    candidates: Array.isArray(internalState.candidates) ? internalState.candidates : [],
    voters: votersToObject(internalState.voters),
    resetCounts: internalState.resetCounts || {},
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
    viewClosed: false,
    videosHidden: false,
    tieRevoteActive: false,
    tieCandidateIds: [],
    candidates: DEFAULT_CANDIDATES,
    voters: {},
    resetCounts: {},
    recentLogs: []
  };
}

function trackMemorySessions(currentSid) {
  const now = Date.now();
  for (const [sid, ts] of memorySessions.entries()) {
    if (now - ts > 25000) memorySessions.delete(sid);
  }
  if (currentSid) memorySessions.set(String(currentSid).slice(0, 64), now);
  return Math.max(1, memorySessions.size);
}

async function getGlobalOnlineCount(sb, currentSid) {
  const rpc = await callSupabaseRpc(sb, "ping_active_session", {
    p_sid: String(currentSid || "").slice(0, 64)
  });
  if (rpc.ok && typeof rpc.data === "number") {
    return Math.max(1, rpc.data);
  }
  return trackMemorySessions(currentSid);
}

function findMyLatestVote(votersObj, devId) {
  if (!devId || !votersObj || typeof votersObj !== "object") return null;
  let latest = null;
  Object.entries(votersObj).forEach(([k, v]) => {
    if (!v || typeof v !== "object") return;
    const owner = v.devId || k.split("#")[0];
    if (owner === devId) {
      if (!latest || (Number(v.ts) || 0) >= (Number(latest.ts) || 0)) latest = v;
    }
  });
  return latest;
}

function sanitizeStateForClient(state, isAdmin) {
  const hideAllVideos = !isAdmin && (Boolean(state.viewClosed) || Boolean(state.videosHidden));
  return {
    status: state.status === "CLOSED" ? "CLOSED" : "OPEN",
    voterMode: state.voterMode === "PARTICIPANT_WITH_UNIT" ? "PARTICIPANT_WITH_UNIT" : "VIP_NO_UNIT",
    viewClosed: Boolean(state.viewClosed),
    videosHidden: Boolean(state.videosHidden),
    tieRevoteActive: Boolean(state.tieRevoteActive) && Array.isArray(state.tieCandidateIds) && state.tieCandidateIds.length === 2,
    tieCandidateIds: Array.isArray(state.tieCandidateIds) ? state.tieCandidateIds : [],
    candidates: hideAllVideos ? [] : (Array.isArray(state.candidates) ? state.candidates : []),
    voters: isAdmin ? votersToObject(state.voters) : {},
    resetCounts: isAdmin ? (state.resetCounts || {}) : {},
    recentLogs: Array.isArray(state.recentLogs) ? state.recentLogs : []
  };
}

module.exports = async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate, proxy-revalidate");
  res.setHeader("Pragma", "no-cache");
  res.setHeader("Expires", "0");

  const sb = getSupabaseConfig();
  const adminPin = cleanEnvString(process.env.ADMIN_PIN) || "2026";
  const clientIp = String(req.headers["x-forwarded-for"] || "unknown").split(",")[0].trim().slice(0, 64);
  const clientDeviceInfo = parseDeviceInfo(req.headers["user-agent"]);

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

      const now = Date.now();

      if (action === "vote") {
        const { devId, name, unit, candidateId } = payload || {};
        const cleanDevId = String(devId || "").trim().slice(0, 80);
        const cleanName = String(name || "").trim().slice(0, 60);
        const cleanUnit = String(unit || "").trim().slice(0, 40);
        const cleanCandId = String(candidateId || "").trim();

        if (!cleanDevId || !cleanCandId) {
          return res.status(400).json({ ok: false, reason: "BAD_REQUEST", error: "ID perangkat/kandidat kosong." });
        }

        const logMsgVip = `${maskTrailingClue(cleanName)} (VIP) telah memberikan suara rahasia! 🤫`;
        const logMsgPart = `${maskTrailingClue(cleanName)} (${maskTrailingClue(cleanUnit)}) telah memberikan suara rahasia! 🤫`;

        const rpc = await callSupabaseRpc(sb, "cast_vote_atomic", {
          p_row_id: ROW_ID,
          p_dev_id: cleanDevId,
          p_name: cleanName,
          p_unit: cleanUnit,
          p_candidate_id: cleanCandId,
          p_log_msg_vip: logMsgVip,
          p_log_msg_part: logMsgPart,
          p_ts: now,
          p_default_state: buildDefaultDbDoc(),
          p_ip: clientIp,
          p_device_info: clientDeviceInfo
        });

        if (!rpc.ok) {
          return res.status(502).json({ ok: false, reason: "DB_UNREACHABLE", error: rpc.error });
        }

        const result = rpc.data || {};
        if (!result.ok) {
          const code = result.reason === "CLOSED" ? 403 : (result.reason === "ALREADY_VOTED" || result.reason === "DUPLICATE_IDENTITY") ? 409 : result.reason === "NOT_FOUND" ? 404 : 400;
          return res.status(code).json({
            ok: false,
            reason: result.reason || "VOTE_REJECTED",
            error: result.error || "Suara ditolak server.",
            votedId: result.votedId || ""
          });
        }

        const normalized = normalizeLoadedState(result.state);
        const onlineCount = await getGlobalOnlineCount(sb, null);
        return res.status(200).json({
          ok: true,
          state: sanitizeStateForClient(normalized, isAdminPinValid),
          myVote: result.myVote || null,
          logMsg: result.logMsg || logMsgVip,
          onlineCount
        });
      }

      if (!isAdminPinValid) return res.status(401).json({ ok: false, reason: "INVALID_PIN", error: "PIN Admin tidak valid." });

      if (action === "simulate_vote") {
        const loaded = await loadStateFromSupabase(sb);
        if (!loaded.ok) return res.status(502).json({ ok: false, reason: "DB_UNREACHABLE", error: loaded.error });

        const current = loaded.data ? normalizeLoadedState(loaded.data) : createInitialState();
        if (!current.candidates || current.candidates.length === 0) {
          return res.status(400).json({ ok: false, reason: "NO_CANDIDATES", error: "Belum ada kandidat video." });
        }
        if (current.status === "CLOSED") {
          return res.status(403).json({ ok: false, reason: "CLOSED", error: "Buka saklar voting terlebih dahulu sebelum simulasi." });
        }

        const poolPool = current.tieRevoteActive && current.tieCandidateIds.length === 2
          ? current.candidates.filter(c => current.tieCandidateIds.includes(c.id))
          : current.candidates;
        const pool = poolPool.length > 0 ? poolPool : current.candidates;

        const isVipMode = current.voterMode !== "PARTICIPANT_WITH_UNIT";
        const whoPool = isVipMode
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
        const pick = pool[Math.floor(Math.random() * pool.length)];
        const who = whoPool[Math.floor(Math.random() * whoPool.length)];
        const simDevId = "SIM_" + now + "_" + Math.random().toString(36).substring(2, 6).toUpperCase();
        const logMsgVip = `${maskTrailingClue(who.name)} (VIP) telah memberikan suara rahasia! 🤫`;
        const logMsgPart = `${maskTrailingClue(who.name)} (${maskTrailingClue(who.unit)}) telah memberikan suara rahasia! 🤫`;

        const rpc = await callSupabaseRpc(sb, "cast_vote_atomic", {
          p_row_id: ROW_ID,
          p_dev_id: simDevId,
          p_name: who.name,
          p_unit: who.unit,
          p_candidate_id: pick.id,
          p_log_msg_vip: logMsgVip,
          p_log_msg_part: logMsgPart,
          p_ts: now,
          p_default_state: buildDefaultDbDoc(),
          p_ip: "SIMULASI",
          p_device_info: "Simulasi Admin"
        });

        if (!rpc.ok || !rpc.data || !rpc.data.ok) {
          return res.status(502).json({
            ok: false,
            reason: "DB_SAVE_FAILED",
            error: (rpc.data && rpc.data.error) || rpc.error || "Gagal simulasi vote."
          });
        }

        const normalized = normalizeLoadedState(rpc.data.state);
        const onlineCount = await getGlobalOnlineCount(sb, null);
        return res.status(200).json({
          ok: true,
          state: sanitizeStateForClient(normalized, true),
          logMsg: rpc.data.logMsg || logMsgVip,
          onlineCount
        });
      }

      const adminActions = new Set([
        "toggle_voting",
        "set_voter_mode",
        "toggle_view_access",
        "toggle_videos_hidden",
        "set_tie_revote",
        "add_candidate",
        "delete_candidate",
        "void_vote",
        "reset_voter_votes",
        "reset_votes"
      ]);

      if (adminActions.has(action)) {
        const rpc = await callSupabaseRpc(sb, "admin_mutate_atomic", {
          p_row_id: ROW_ID,
          p_action: action,
          p_payload: payload || {},
          p_ts: now,
          p_default_state: buildDefaultDbDoc()
        });

        if (!rpc.ok) {
          return res.status(502).json({ ok: false, reason: "DB_SAVE_FAILED", error: rpc.error });
        }
        const result = rpc.data || {};
        if (!result.ok) {
          const code = result.reason === "VOTER_NOT_FOUND" ? 404 : 400;
          return res.status(code).json({
            ok: false,
            reason: result.reason || "ADMIN_ACTION_FAILED",
            error: result.error || "Gagal memproses perintah admin."
          });
        }

        const normalized = normalizeLoadedState(result.state);
        const onlineCount = await getGlobalOnlineCount(sb, null);
        return res.status(200).json({
          ok: true,
          state: sanitizeStateForClient(normalized, true),
          onlineCount
        });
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

      const [onlineCount, loaded] = await Promise.all([
        getGlobalOnlineCount(sb, sid),
        loadStateFromSupabase(sb)
      ]);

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

      const normalizedState = normalizeLoadedState(data);
      const myVote = devId ? findMyLatestVote(normalizedState.voters, devId) : null;
      return res.status(200).json({ ok: true, state: sanitizeStateForClient(normalizedState, isAdmin), myVote, onlineCount, warning: "" });
    }

    return res.status(405).json({ ok: false, error: "Method Not Allowed" });
  } catch (err) {
    return res.status(500).json({ ok: false, reason: "SERVER_EXCEPTION", error: err.message || "Internal Server Error" });
  }
};
