const engine = new Worker(new URL("./stockfish/stockfish.js", import.meta.url));
const pending = [];
let activeRequest = null;
let engineReady = false;

function send(command) {
  engine.postMessage(command);
}

function scoreFromUci(type, value) {
  const score = Number(value);
  if (type === "cp") return score;
  if (score === 0) return -100000;
  return Math.sign(score) * (100000 - Math.abs(score) * 2);
}

function parseInfo(line, request) {
  const tokens = line.trim().split(/\s+/);
  const depth = Number(tokens[tokens.indexOf("depth") + 1]);
  const nodes = Number(tokens[tokens.indexOf("nodes") + 1]);
  const scoreIndex = tokens.indexOf("score");
  if (!Number.isFinite(depth) || scoreIndex < 0) return;
  const score = scoreFromUci(tokens[scoreIndex + 1], tokens[scoreIndex + 2]);
  const pvIndex = tokens.indexOf("pv");
  const pv = pvIndex >= 0 ? tokens[pvIndex + 1] : null;
  request.progress = {
    depth,
    maxDepth: request.maxDepth,
    nodes: Number.isFinite(nodes) ? nodes : 0,
    score,
    bestMove: pv ? parseMove(pv) : null,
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
  const progress = request.progress || { depth: 0, maxDepth: request.maxDepth, nodes: 0, score: 0 };
  self.postMessage({
    id: request.id,
    result: request.action === "evaluate"
      ? progress.score
      : {
        move,
        score: progress.score,
        nodes: progress.nodes,
        depth: progress.depth,
        elapsedMs: Date.now() - request.startedAt,
      },
  });
  runNext();
}

function finishEvaluation(line) {
  const request = activeRequest;
  const match = /^Total evaluation:\s*([+-]?\d+(?:\.\d+)?) \(white side\)$/.exec(line);
  if (!request || !match) return;
  const whiteScore = Math.round(Number(match[1]) * 100);
  const turn = request.fen.split(/\s+/)[1] === "w"
    ? (request.moves.length % 2 ? "b" : "w")
    : (request.moves.length % 2 ? "w" : "b");
  activeRequest = null;
  self.postMessage({ id: request.id, result: turn === "w" ? whiteScore : -whiteScore });
  runNext();
}

function runNext() {
  if (!engineReady || activeRequest || !pending.length) return;
  const request = pending.shift();
  activeRequest = { ...request, startedAt: Date.now(), progress: null };
  send(`position fen ${request.fen}${request.moves.length ? ` moves ${request.moves.join(" ")}` : ""}`);
  send(request.action === "evaluate" ? "eval" : `go movetime ${request.timeMs} depth ${request.maxDepth}`);
}

engine.addEventListener("message", (event) => {
  const line = String(event.data).trim();
  if (line === "uciok") {
    send("setoption name Hash value 16");
    send("setoption name Skill Level value 20");
    send("setoption name UCI_AnalyseMode value true");
    send("setoption name Move Overhead value 0");
    send("setoption name Minimum Thinking Time value 0");
    send("isready");
  } else if (line === "readyok") {
    engineReady = true;
    self.postMessage({ type: "ready", engine: "Stockfish 10 · classical evaluation (NNUE disabled)" });
    runNext();
  } else if (activeRequest?.action === "evaluate" && line.startsWith("Total evaluation:")) {
    finishEvaluation(line);
  } else if (activeRequest && line.startsWith("info ")) {
    parseInfo(line, activeRequest);
  } else if (activeRequest && line.startsWith("bestmove ")) {
    finishRequest(line);
  }
});

engine.addEventListener("error", (event) => {
  const error = event.message || "Stockfish worker failed to load.";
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
    maxDepth: Math.max(1, Math.min(12, Math.trunc(Number(request.maxDepth) || 12))),
    timeMs: Math.max(1000, Math.min(15000, Number(request.timeMs) || 5000)),
  });
  runNext();
});

send("uci");
