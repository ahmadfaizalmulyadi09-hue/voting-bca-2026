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

function createInitialState() {
  return {
    status: "OPEN",
    candidates: DEFAULT_CANDIDATES,
    voters: {},
    recentLogs: []
  };
}

module.exports = async function handler(req, res) {
  const dbUrl = (process.env.NPOINT_URL || "").trim().replace(/\/+$/, "");
  const adminPin = (process.env.ADMIN_PIN || "2026").trim();

  if (!dbUrl) {
    return res.status(500).json({ ok: false, error: "NPOINT_URL belum diatur di Vercel" });
  }

  const clientIp = String(req.headers["x-forwarded-for"] || "unknown").split(",")[0].trim();

  try {
    if (req.method === "GET") {
      const dbRes = await fetch(`${dbUrl}?t=${Date.now()}`);
      if (!dbRes.ok) {
        return res.status(502).json({ ok: false, error: "Gagal membaca database" });
      }
      const data = await dbRes.json();

      if (!data || !Array.isArray(data.candidates)) {
        const initState = createInitialState();
        await fetch(dbUrl, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(initState)
        });
        return res.status(200).json({ ok: true, state: initState });
      }

      return res.status(200).json({
        ok: true,
        state: {
          status: data.status || "OPEN",
          candidates: data.candidates,
          voters: data.voters || {},
          recentLogs: Array.isArray(data.recentLogs) ? data.recentLogs : []
        }
      });
    }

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
        if (record.count >= 4) {
          record.lockUntil = Date.now() + 60 * 1000;
          record.count = 0;
        }
        failedPinAttempts.set(clientIp, record);
        return res.status(401).json({ ok: false, reason: "INVALID_PIN" });
      }

      const dbRes = await fetch(`${dbUrl}?t=${Date.now()}`);
      const rawData = dbRes.ok ? await dbRes.json() : null;
      const state = rawData && Array.isArray(rawData.candidates)
        ? {
            status: rawData.status || "OPEN",
            candidates: rawData.candidates,
            voters: rawData.voters || {},
            recentLogs: Array.isArray(rawData.recentLogs) ? rawData.recentLogs : []
          }
        : createInitialState();

      if (action === "vote") {
        const { devId, name, unit, candidateId } = payload || {};
        if (state.status === "CLOSED") {
          return res.status(403).json({ ok: false, reason: "CLOSED" });
        }
        if (!devId || !candidateId) {
          return res.status(400).json({ ok: false, reason: "BAD_REQUEST" });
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
          name: String(name || "Peserta").slice(0, 60),
          unit: String(unit || "-").slice(0, 40),
          candidateId,
          ts: Date.now()
        };

        const logMsg = `${state.voters[devId].name} (${state.voters[devId].unit}) memilih "${target.title}"`;
        const logEntry = { id: "LOG_" + Date.now(), text: logMsg };
        state.recentLogs = [logEntry, ...state.recentLogs].slice(0, 15);

        await fetch(dbUrl, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(state)
        });

        return res.status(200).json({ ok: true, state, logMsg });
      }

      if (action === "admin_sync") {
        if (String(pin || "").trim() !== adminPin) {
          return res.status(401).json({ ok: false, reason: "UNAUTHORIZED" });
        }
        const nextState = payload && payload.state ? payload.state : state;
        await fetch(dbUrl, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(nextState)
        });
        return res.status(200).json({ ok: true, state: nextState });
      }

      return res.status(400).json({ ok: false, reason: "UNKNOWN_ACTION" });
    }

    return res.status(405).json({ ok: false, error: "Method Not Allowed" });
  } catch (err) {
    return res.status(500).json({ ok: false, error: "Internal Server Error" });
  }
};
