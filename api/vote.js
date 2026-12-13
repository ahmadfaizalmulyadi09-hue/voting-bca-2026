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
let lastSessionPersistTs = 0;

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
    candidates: DEFAULT_CANDIDATES,
    voters: {},
    recentLogs: [],
    activeSessions: {}
  };
}

function pruneAndMergeSessions(persistedSessions, currentSid, now) {
  const TTL_MS = 25000;
  const merged = {};

  if (persistedSessions && typeof persistedSessions === "object") {
    for (const [sid, ts] of Object.entries(persistedSessions)) {
      if (now - Number(ts) <= TTL_MS) {
        merged[sid] = Number(ts);
      }
    }
  }

  for (const [sid, ts] of memorySessions.entries()) {
    if (now - ts <= TTL_MS) {
      merged[sid] = Math.max(merged[sid] || 0, ts);
    } else {
      memorySessions.delete(sid);
    }
  }

  if (currentSid) {
    const cleanSid = String(currentSid).slice(0, 64);
    memorySessions.set(cleanSid, now);
    merged[cleanSid] = now;
  }

  return merged;
}

function sanitizeStateForClient(state, isAdmin, requesterDevId) {
  const allVoters = state.voters || {};
  const myVote = requesterDevId && allVoters[requesterDevId] ? allVoters[requesterDevId] : null;
  return {
    status: state.status || "OPEN",
    candidates: state.candidates || [],
    voters: isAdmin ? allVoters : {},
    recentLogs: Array.isArray(state.recentLogs) ? state.recentLogs : [],
    activeSessions: {}
  };
}

module.exports = async function handler(req, res) {
  const dbUrl = normalizeNpointUrl(process.env.NPOINT_URL);
  const adminPin = String(process.env.ADMIN_PIN || "2026").trim();
  const clientIp = String(req.headers["x-forwarded-for"] || "unknown").split(",")[0].trim();

  try {
    if (req.method === "POST") {
      const body = typeof req.body === "string" ? JSON.parse(req.body) : (req.body || {});
      const { action, pin, payload } = body;

      if (action === "verify_pin") {
        const record = failedPinAttempts.get(clientIp) || { count: 0, lockUntil: 0 };
        if (Date.now() < record.lockUntil) {
          return res.status(429).json({ ok: false, reason: "LOCKED_TEMP" });
        }
        if (String(pin || "").trim() === adminPin) {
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

      const dbRes = await fetch(`${dbUrl}?t=${Date.now()}`);
      if (!dbRes.ok) {
        return res.status(502).json({ ok: false, reason: "DB_UNREACHABLE", error: `npoint.io merespons HTTP ${dbRes.status}` });
      }
      const rawData = await dbRes.json();
      const now = Date.now();
      const state = rawData && Array.isArray(rawData.candidates)
        ? {
            status: rawData.status || "OPEN",
            candidates: rawData.candidates,
            voters: rawData.voters || {},
            recentLogs: Array.isArray(rawData.recentLogs) ? rawData.recentLogs : [],
            activeSessions: pruneAndMergeSessions(rawData.activeSessions, null, now)
          }
        : createInitialState();

      if (action === "vote") {
        const { devId, name, unit, candidateId } = payload || {};
        const cleanName = String(name || "").trim().slice(0, 60);
        const cleanUnit = String(unit || "").trim().slice(0, 40);

        if (state.status === "CLOSED") {
          return res.status(403).json({ ok: false, reason: "CLOSED" });
        }
        if (!devId || !candidateId) {
          return res.status(400).json({ ok: false, reason: "BAD_REQUEST" });
        }
        if (!cleanName || !cleanUnit || cleanUnit === "-") {
          return res.status(400).json({ ok: false, reason: "MISSING_IDENTITY" });
        }
        if (state.voters && state.voters[devId]) {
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
          candidateId,
          ts: now
        };

        const maskedName = maskTrailingClue(cleanName);
        const maskedUnit = maskTrailingClue(cleanUnit);
        const logMsg = `${maskedName} (${maskedUnit}) telah memberikan suara rahasia! 🤫`;
        const logEntry = { id: "LOG_" + now, text: logMsg };
        state.recentLogs = [logEntry, ...state.recentLogs].slice(0, 15);

        await fetch(dbUrl, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(state)
        });

        return res.status(200).json({
          ok: true,
          state: sanitizeStateForClient(state, false, devId),
          myVote: state.voters[devId],
          logMsg,
          onlineCount: Math.max(1, Object.keys(state.activeSessions || {}).length)
        });
      }

      if (action === "void_vote") {
        if (String(pin || "").trim() !== adminPin) {
          return res.status(401).json({ ok: false, reason: "INVALID_PIN" });
        }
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
          state: sanitizeStateForClient(state, true, ""),
          onlineCount: Math.max(1, Object.keys(state.activeSessions || {}).length)
        });
      }

      if (action === "admin_sync") {
        if (String(pin || "").trim() !== adminPin) {
          return res.status(401).json({ ok: false, reason: "INVALID_PIN" });
        }
        const nextState = payload && payload.state ? payload.state : state;
        nextState.activeSessions = state.activeSessions || {};
        await fetch(dbUrl, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(nextState)
        });
        return res.status(200).json({
          ok: true,
          state: sanitizeStateForClient(nextState, true, ""),
          onlineCount: Math.max(1, Object.keys(nextState.activeSessions).length)
        });
      }

      return res.status(400).json({ ok: false, reason: "UNKNOWN_ACTION" });
    }

    if (req.method === "GET") {
      if (!dbUrl) {
        return res.status(500).json({ ok: false, reason: "MISSING_NPOINT_URL", error: "NPOINT_URL belum diatur di Vercel" });
      }

      const sid = (req.query && req.query.sid) || "";
      const devId = (req.query && req.query.devId) || "";
      const reqPin = String((req.query && req.query.pin) || "").trim();
      const isAdmin = reqPin !== "" && reqPin === adminPin;

      const now = Date.now();
      const dbRes = await fetch(`${dbUrl}?t=${now}`);
      if (!dbRes.ok) {
        return res.status(502).json({ ok: false, reason: "DB_UNREACHABLE", error: `npoint.io merespons HTTP ${dbRes.status}` });
      }

      const data = await dbRes.json();
      if (!data || !Array.isArray(data.candidates)) {
        const initState = createInitialState();
        initState.activeSessions = pruneAndMergeSessions({}, sid, now);
        await fetch(dbUrl, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(initState)
        });
        return res.status(200).json({
          ok: true,
          state: sanitizeStateForClient(initState, isAdmin, devId),
          myVote: null,
          onlineCount: Math.max(1, Object.keys(initState.activeSessions).length)
        });
      }

      const prevSessions = data.activeSessions || {};
      const mergedSessions = pruneAndMergeSessions(prevSessions, sid, now);
      const isNewSession = sid && !prevSessions[sid];
      const shouldPersist = isNewSession || (now - lastSessionPersistTs > 9000);

      const cleanState = {
        status: data.status || "OPEN",
        candidates: data.candidates,
        voters: data.voters || {},
        recentLogs: Array.isArray(data.recentLogs) ? data.recentLogs : [],
        activeSessions: mergedSessions
      };

      if (shouldPersist) {
        lastSessionPersistTs = now;
        await fetch(dbUrl, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(cleanState)
        }).catch(() => {});
      }

      const myVote = devId && cleanState.voters[devId] ? cleanState.voters[devId] : null;

      return res.status(200).json({
        ok: true,
        state: sanitizeStateForClient(cleanState, isAdmin, devId),
        myVote,
        onlineCount: Math.max(1, Object.keys(mergedSessions).length)
      });
    }

    return res.status(405).json({ ok: false, error: "Method Not Allowed" });
  } catch (err) {
    return res.status(500).json({ ok: false, reason: "SERVER_EXCEPTION", error: err.message || "Internal Server Error" });
  }
};
