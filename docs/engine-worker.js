const engine = new Worker(new URL("./stockfish/stockfish.js", import.meta.url));
const pending = [];
let activeRequest = null;
let engineReady = false;

function send(command) {
  engine.postMessage(command);
}

function scoreFromUci(type, value, rootTurn) {
  const score = Number(value);
  if (!Number.isFinite(score) || !["cp", "mate"].includes(type)) return null;
  if (type === "mate") {
    const rootWinning = score === 0 ? false : score > 0;
    return {
      type: "mate",
      value: Math.abs(score),
      winning: rootTurn === "w" ? rootWinning : !rootWinning,
    };
  }
  return { type: "cp", value: rootTurn === "w" ? score : -score };
}

function parseInfo(line, request) {
  const tokens = line.trim().split(/\s+/);
  const tokenValue = (name) => {
    const index = tokens.indexOf(name);
    return index >= 0 ? tokens[index + 1] : null;
  };
  const depth = Number(tokenValue("depth"));
  const nodes = Number(tokenValue("nodes"));
  const nps = Number(tokenValue("nps"));
  const scoreIndex = tokens.indexOf("score");
  if (!Number.isFinite(depth) || scoreIndex < 0) return;
  const score = scoreFromUci(tokens[scoreIndex + 1], tokens[scoreIndex + 2], request.rootTurn);
  if (!score) return;
  const pvIndex = tokens.indexOf("pv");
  const pv = pvIndex >= 0 ? tokens.slice(pvIndex + 1).map(parseMove).filter(Boolean) : [];
  const rankIndex = tokens.indexOf("multipv");
  const rank = rankIndex >= 0 ? Number(tokens[rankIndex + 1]) : 1;
  if (request.infoDepth !== depth) {
    request.lines = new Map();
    request.infoDepth = depth;
  }
  request.lines.set(rank, { rank, score, pv });
  const candidates = [...request.lines.values()].sort((a, b) => a.rank - b.rank);
  request.progress = {
    depth,
    maxDepth: request.maxDepth,
    nodes: Number.isFinite(nodes) ? nodes : 0,
    nps: Number.isFinite(nps) ? nps : 0,
    score: candidates[0]?.score ?? score,
    bestMove: candidates[0]?.pv[0] ?? null,
    candidates,
  };
  if (request.action === "search") {
    self.postMessage({ id: request.id, type: "progress", progress: request.progress });
  }
}

function parseMove(uci) {
  if (!uci || !/^[a-h][1-8][a-h][1-8][qrbn]?$/.test(uci)) return null;
  return {
    from: uci.slice(0, 2),
    to: uci.slice(2, 4),
    ...(uci[4] ? { promotion: uci[4] } : {}),
  };
}

function finishRequest(line) {
  const request = activeRequest;
  if (!request) return;
  activeRequest = null;
  const move = parseMove(line.trim().split(/\s+/)[1]);
  const progress = request.progress || { depth: 0, maxDepth: request.maxDepth, nodes: 0, nps: 0, score: { type: "cp", value: 0 }, candidates: [] };
  self.postMessage({
    id: request.id,
    result: request.action === "evaluate"
      ? progress.score
      : {
        move,
        score: progress.score,
        nodes: progress.nodes,
        nps: progress.nps,
        depth: progress.depth,
        candidates: progress.candidates,
        elapsedMs: Date.now() - request.startedAt,
      },
  });
  runNext();
}

function runNext() {
  if (!engineReady || activeRequest || !pending.length) return;
  const request = pending.shift();
  let rootTurn = request.fen.split(/\s+/)[1] === "b" ? "b" : "w";
  if (request.moves.length % 2) rootTurn = rootTurn === "w" ? "b" : "w";
  activeRequest = { ...request, rootTurn, startedAt: Date.now(), progress: null, lines: new Map() };
  send(`setoption name Skill Level value ${request.mode === "play" ? request.skillLevel : 20}`);
  send(`setoption name MultiPV value ${request.mode === "analysis" ? 5 : 1}`);
  send(`setoption name UCI_AnalyseMode value ${request.mode === "analysis"}`);
  send(`position fen ${request.fen}${request.moves.length ? ` moves ${request.moves.join(" ")}` : ""}`);
  send(request.action === "evaluate" ? "go depth 1" : `go movetime ${request.timeMs} depth ${request.maxDepth}`);
}

engine.addEventListener("message", (event) => {
  const line = String(event.data).trim();
  if (line === "uciok") {
    send("setoption name Hash value 16");
    send("setoption name Move Overhead value 0");
    send("setoption name Minimum Thinking Time value 0");
    send("isready");
  } else if (line === "readyok") {
    engineReady = true;
    self.postMessage({ type: "ready", engine: "Deffish" });
    runNext();
  } else if (activeRequest && line.startsWith("info ")) {
    parseInfo(line, activeRequest);
  } else if (activeRequest && line.startsWith("bestmove ")) {
    finishRequest(line);
  }
});

engine.addEventListener("error", (event) => {
  const error = event.message || "Deffish could not start.";
  if (activeRequest) self.postMessage({ id: activeRequest.id, error });
  for (const request of pending.splice(0)) self.postMessage({ id: request.id, error });
  activeRequest = null;
});

self.addEventListener("message", (event) => {
  const request = event.data;
  if (request.action !== "search" && request.action !== "evaluate") return;
  pending.push({
    ...request,
    fen: String(request.fen),
    moves: Array.isArray(request.moves) ? request.moves : [],
    mode: request.mode === "analysis" ? "analysis" : "play",
    skillLevel: Math.max(1, Math.min(20, Math.trunc(Number(request.skillLevel) || 10))),
    maxDepth: Math.max(1, Math.min(45, Math.trunc(Number(request.maxDepth) || 20))),
    timeMs: Math.max(1000, Math.min(20000, Number(request.timeMs) || 5000)),
  });
  runNext();
});

send("uci");
