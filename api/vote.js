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

const failedPinAttempts = new Map();
const memorySessions = new Map();

function normalizeNpointUrl(raw) {
  let url = String(raw || "").trim().replace(/\/+$/, "");
  if (!url) return "";
  const docsMatch = url.match(/npoint\.io\/docs\/([a-zA-Z0-9_-]+)/);
  if (docsMatch && docsMatch[1]) {
    return `https://api.npoint.io/${docsMatch[1]}`;
  }
  return url;
}

function maskTrailingClue(str) {
  const clean = String(str || "").trim();
  if (!clean) return "***";
  if (clean.length === 1) return "*";
  if (clean.length === 2) return "*" + clean.slice(-1);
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
  const TTL_MS = 20000;

  for (const [sid, ts] of memorySessions.entries()) {
    if (now - ts > TTL_MS) {
      memorySessions.delete(sid);
    }
  }

  if (currentSid) {
    const cleanSid = String(currentSid).slice(0, 64);
    memorySessions.set(cleanSid, now);
  }

  return Math.max(1, memorySessions.size);
}

function sanitizeStateForClient(state, isAdmin) {
  return {
    status: state.status === "CLOSED" ? "CLOSED" : "OPEN",
    voterMode: state.voterMode === "PARTICIPANT_WITH_UNIT" ? "PARTICIPANT_WITH_UNIT" : "VIP_NO_UNIT",
    candidates: Array.isArray(state.candidates) ? state.candidates : [],
    voters: isAdmin ? (state.voters || {}) : {},
    recentLogs: Array.isArray(state.recentLogs) ? state.recentLogs : []
  };
}

module.exports = async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate, proxy-revalidate");
  res.setHeader("Pragma", "no-cache");
  res.setHeader("Expires", "0");

  const dbUrl = normalizeNpointUrl(process.env.NPOINT_URL);
  const adminPin = String(process.env.ADMIN_PIN || "2026").trim();
  const clientIp = String(req.headers["x-forwarded-for"] || "unknown").split(",")[0].trim();

  try {
    if (req.method === "POST") {
      const body = typeof req.body === "string" ? JSON.parse(req.body) : (req.body || {});
      const { action, pin, payload } = body;
      const isAdminPinValid = String(pin || "").trim() === adminPin;

      if (action === "verify_pin") {
        const record = failedPinAttempts.get(clientIp) || { count: 0, lockUntil: 0 };
        if (Date.now() < record.lockUntil) {
          return res.status(429).json({ ok: false, reason: "LOCKED_TEMP" });
        }
        if (isAdminPinValid) {
          failedPinAttempts.delete(clientIp);
          return res.status(200).json({ ok: true });
        }
        record.count += 1;
        if (record.count >= 5) {
          record.lockUntil = Date.now() + 60 * 1000;
          record.count = 0;
        }
        failedPinAttempts.set(clientIp, record);
        return res.status(401).json({ ok: false, reason: "INVALID_PIN" });
      }

      if (!dbUrl) {
        return res.status(500).json({ ok: false, reason: "MISSING_NPOINT_URL", error: "NPOINT_URL belum diatur di Vercel" });
      }

      const dbRes = await fetch(`${dbUrl}?t=${Date.now()}`, { cache: "no-store" });
      if (!dbRes.ok) {
        return res.status(502).json({ ok: false, reason: "DB_UNREACHABLE", error: `npoint.io merespons HTTP ${dbRes.status}` });
      }

      const rawData = await dbRes.json();
      const now = Date.now();
      const state = rawData && Array.isArray(rawData.candidates)
        ? {
            status: rawData.status === "CLOSED" ? "CLOSED" : "OPEN",
            voterMode: rawData.voterMode === "PARTICIPANT_WITH_UNIT" ? "PARTICIPANT_WITH_UNIT" : "VIP_NO_UNIT",
            candidates: rawData.candidates,
            voters: rawData.voters && typeof rawData.voters === "object" ? rawData.voters : {},
            recentLogs: Array.isArray(rawData.recentLogs) ? rawData.recentLogs : []
          }
        : createInitialState();

      if (action === "vote") {
        const { devId, name, unit, candidateId } = payload || {};
        const cleanName = String(name || "").trim().slice(0, 60);
        const isVipMode = state.voterMode !== "PARTICIPANT_WITH_UNIT";
        const cleanUnit = isVipMode
          ? "Jajaran Atasan / VIP"
          : String(unit || "").trim().slice(0, 40);

        if (state.status === "CLOSED") {
          return res.status(403).json({ ok: false, reason: "CLOSED" });
        }
        if (!devId || !candidateId) {
          return res.status(400).json({ ok: false, reason: "BAD_REQUEST" });
        }
        if (!cleanName || (!isVipMode && (!cleanUnit || cleanUnit === "-"))) {
          return res.status(400).json({ ok: false, reason: "MISSING_IDENTITY" });
        }
        if (state.voters[devId]) {
          return res.status(409).json({
            ok: false,
            reason: "ALREADY_VOTED",
            votedId: state.voters[devId].candidateId
          });
        }

        const target = state.candidates.find(c => c.id === candidateId);
        if (!target) {
          return res.status(404).json({ ok: false, reason: "NOT_FOUND" });
        }

        target.votes = (Number(target.votes) || 0) + 1;
        state.voters[devId] = {
          name: cleanName,
          unit: cleanUnit,
          role: isVipMode ? "VIP" : "PARTICIPANT",
          candidateId,
          ts: now
        };

        const maskedName = maskTrailingClue(cleanName);
        const maskedUnit = isVipMode ? "VIP" : maskTrailingClue(cleanUnit);
        const logMsg = `${maskedName} (${maskedUnit}) telah memberikan suara rahasia! 🤫`;
        const logEntry = { id: "LOG_" + now, text: logMsg };
        state.recentLogs = [logEntry, ...state.recentLogs].slice(0, 15);

        const saveRes = await fetch(dbUrl, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(state)
        });
        if (!saveRes.ok) {
          return res.status(502).json({ ok: false, reason: "DB_SAVE_FAILED" });
        }

        return res.status(200).json({
          ok: true,
          state: sanitizeStateForClient(state, isAdminPinValid),
          myVote: state.voters[devId],
          logMsg,
          onlineCount: trackActiveSessions(null)
        });
      }

      /* Semua aksi admin wajib PIN valid */
      if (!isAdminPinValid) {
        return res.status(401).json({ ok: false, reason: "INVALID_PIN" });
      }

      if (action === "toggle_voting") {
        state.status = state.status === "CLOSED" ? "OPEN" : "CLOSED";
        await fetch(dbUrl, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(state)
        });
        return res.status(200).json({
          ok: true,
          state: sanitizeStateForClient(state, true),
          onlineCount: trackActiveSessions(null)
        });
      }

      if (action === "set_voter_mode") {
        const nextMode = payload && payload.voterMode;
        if (nextMode !== "VIP_NO_UNIT" && nextMode !== "PARTICIPANT_WITH_UNIT") {
          return res.status(400).json({ ok: false, reason: "INVALID_MODE" });
        }
        state.voterMode = nextMode;
        await fetch(dbUrl, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(state)
        });
        return res.status(200).json({
          ok: true,
          state: sanitizeStateForClient(state, true),
          onlineCount: trackActiveSessions(null)
        });
      }

      if (action === "add_candidate") {
        const title = String((payload && payload.title) || "").trim().slice(0, 90);
        const team = String((payload && payload.team) || "Tim BCA Serang").trim().slice(0, 60);
        const url = String((payload && payload.url) || "").trim().slice(0, 300);
        if (!title || !url) {
          return res.status(400).json({ ok: false, reason: "BAD_REQUEST" });
        }

        state.candidates.push({
          id: "vid_" + now,
          title,
          team,
          url,
          votes: 0
        });

        await fetch(dbUrl, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(state)
        });

        return res.status(200).json({
          ok: true,
          state: sanitizeStateForClient(state, true),
          onlineCount: trackActiveSessions(null)
        });
      }

      if (action === "delete_candidate") {
        const targetId = String((payload && payload.id) || "").trim();
        state.candidates = state.candidates.filter(c => c.id !== targetId);

        await fetch(dbUrl, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(state)
        });

        return res.status(200).json({
          ok: true,
          state: sanitizeStateForClient(state, true),
          onlineCount: trackActiveSessions(null)
        });
      }

      if (action === "void_vote") {
        const targetDevId = String((payload && payload.devId) || "").trim();
        if (!targetDevId || !state.voters[targetDevId]) {
          return res.status(404).json({ ok: false, reason: "VOTER_NOT_FOUND" });
        }

        const removedVoter = state.voters[targetDevId];
        const targetCand = state.candidates.find(c => c.id === removedVoter.candidateId);
        if (targetCand && Number(targetCand.votes) > 0) {
          targetCand.votes = Number(targetCand.votes) - 1;
        }
        delete state.voters[targetDevId];

        await fetch(dbUrl, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(state)
        });

        return res.status(200).json({
          ok: true,
          state: sanitizeStateForClient(state, true),
          onlineCount: trackActiveSessions(null)
        });
      }

      if (action === "reset_votes") {
        state.candidates.forEach(c => (c.votes = 0));
        state.voters = {};
        state.recentLogs = [];

        await fetch(dbUrl, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(state)
        });

        return res.status(200).json({
          ok: true,
          state: sanitizeStateForClient(state, true),
          onlineCount: trackActiveSessions(null)
        });
      }

      if (action === "simulate_vote") {
        if (!state.candidates || state.candidates.length === 0) {
          return res.status(400).json({ ok: false, reason: "NO_CANDIDATES" });
        }
        const isVipMode = state.voterMode !== "PARTICIPANT_WITH_UNIT";
        const samplePool = isVipMode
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
        const who = samplePool[Math.floor(Math.random() * samplePool.length)];
        const simDevId = "SIM_" + now + "_" + Math.random().toString(36).substring(2, 5).toUpperCase();

        pick.votes = (Number(pick.votes) || 0) + 1;
        state.voters[simDevId] = {
          name: who.name,
          unit: who.unit,
          role: isVipMode ? "VIP" : "PARTICIPANT",
          candidateId: pick.id,
          ts: now
        };

        const logMsg = `${maskTrailingClue(who.name)} (${isVipMode ? "VIP" : maskTrailingClue(who.unit)}) telah memberikan suara rahasia! 🤫`;
        const logEntry = { id: "LOG_" + now, text: logMsg };
        state.recentLogs = [logEntry, ...state.recentLogs].slice(0, 15);

        await fetch(dbUrl, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(state)
        });

        return res.status(200).json({
          ok: true,
          state: sanitizeStateForClient(state, true),
          logMsg,
          onlineCount: trackActiveSessions(null)
        });
      }

      return res.status(400).json({ ok: false, reason: "UNKNOWN_ACTION" });
    }

    /* GET: 100% READ-ONLY dari npoint.io (TIDAK PERNAH menimpa database) */
    if (req.method === "GET") {
      if (!dbUrl) {
        return res.status(500).json({ ok: false, reason: "MISSING_NPOINT_URL", error: "NPOINT_URL belum diatur di Vercel" });
      }

      const sid = (req.query && req.query.sid) || "";
      const devId = (req.query && req.query.devId) || "";
      const reqPin = String((req.query && req.query.pin) || "").trim();
      const isAdmin = reqPin !== "" && reqPin === adminPin;
      const onlineCount = trackActiveSessions(sid);

      const dbRes = await fetch(`${dbUrl}?t=${Date.now()}`, { cache: "no-store" });
      if (!dbRes.ok) {
        return res.status(502).json({ ok: false, reason: "DB_UNREACHABLE", error: `npoint.io merespons HTTP ${dbRes.status}` });
      }

      const data = await dbRes.json();
      if (!data || !Array.isArray(data.candidates)) {
        const initState = createInitialState();
        await fetch(dbUrl, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(initState)
        });
        return res.status(200).json({
          ok: true,
          state: sanitizeStateForClient(initState, isAdmin),
          myVote: null,
          onlineCount
        });
      }

      const votersObj = data.voters && typeof data.voters === "object" ? data.voters : {};
      const myVote = devId && votersObj[devId] ? votersObj[devId] : null;

      return res.status(200).json({
        ok: true,
        state: sanitizeStateForClient(data, isAdmin),
        myVote,
        onlineCount
      });
    }

    return res.status(405).json({ ok: false, error: "Method Not Allowed" });
  } catch (err) {
    return res.status(500).json({ ok: false, reason: "SERVER_EXCEPTION", error: err.message || "Internal Server Error" });
  }
};
