import { Chess } from "./vendor/chess.js";

const PIECES = {
  K: "♔", Q: "♕", R: "♖", B: "♗", N: "♘", P: "♙",
  k: "♚", q: "♛", r: "♜", b: "♝", n: "♞", p: "♟",
};
const MATE = 100000;
const boardElement = document.querySelector("#board");
const game = new Chess();
const state = {
  player: "w",
  flipped: false,
  selected: null,
  targets: [],
  lastMove: null,
  mode: "play",
  candidates: [],
  userArrows: [],
  drawMode: false,
  arrowStart: null,
  pointerArrow: null,
  consumeClick: false,
  startFen: game.fen(),
  searchProgress: null,
  resultStatus: null,
  busy: false,
};

const depthSelect = document.querySelector("#depth-select");
const timeSelect = document.querySelector("#time-select");
const skillLevel = document.querySelector("#skill-level");
const analyzeButton = document.querySelector("#analyze");
const fenInput = document.querySelector("#fen-input");
const fenMessage = document.querySelector("#fen-message");
const bestLines = document.querySelector("#best-lines");
const engineWorker = new Worker("./engine-worker.js", { type: "module" });
const engineRequests = new Map();
let nextRequestId = 1;

engineWorker.addEventListener("message", (event) => {
  const { id, type, result, error, progress } = event.data;
  if (type === "ready") {
    render();
    return;
  }
  const request = engineRequests.get(id);
  if (!request) return;
  if (type === "progress") {
    state.searchProgress = progress;
    const detail = `Depth ${progress.depth}/${progress.maxDepth} · ${progress.nodes.toLocaleString()} nodes`;
    document.querySelector("#game-status").textContent = `Analyzing · ${detail}`;
    updateEvaluation(progress.score);
    state.candidates = progress.candidates || [];
    renderCandidates();
    return;
  }
  engineRequests.delete(id);
  state.searchProgress = null;
  if (error) request.reject(new Error(error));
  else request.resolve(result);
});

engineWorker.addEventListener("error", (event) => {
  state.resultStatus = `Deffish is unavailable: ${event.message}`;
  for (const request of engineRequests.values()) request.reject(new Error(event.message));
  engineRequests.clear();
  render();
});

function requestEngine(action) {
  return new Promise((resolve, reject) => {
    const id = nextRequestId++;
    engineRequests.set(id, { resolve, reject });
    engineWorker.postMessage({
      id,
      action,
      fen: state.startFen,
      moves: game.history({ verbose: true }).map((move) =>
        `${move.from}${move.to}${move.promotion || ""}`),
      mode: state.mode,
      skillLevel: Number(skillLevel.value),
      maxDepth: Number(depthSelect.value),
      timeMs: Number(timeSelect.value) * 1000,
    });
  });
}

function squareName(row, col) {
  return `${"abcdefgh"[col]}${8 - row}`;
}

function visualSquare(row, col) {
  return state.flipped ? [7 - row, 7 - col] : [row, col];
}

function renderBoard() {
  const matrix = game.board();
  const inCheckKing = game.isCheck() ? game.board().flat().findIndex((piece) => piece?.type === "k" && piece.color === game.turn()) : -1;
  const kingSquare = game.isCheck() && inCheckKing >= 0
    ? squareName(Math.floor(inCheckKing / 8), inCheckKing % 8)
    : null;
  document.querySelector("#rank-coordinates").innerHTML =
    (state.flipped ? [1, 2, 3, 4, 5, 6, 7, 8] : [8, 7, 6, 5, 4, 3, 2, 1])
      .map((rank) => `<span>${rank}</span>`).join("");
  document.querySelector("#file-coordinates").innerHTML =
    (state.flipped ? [..."hgfedcba"] : [..."abcdefgh"])
      .map((file) => `<span>${file}</span>`).join("");
  boardElement.innerHTML = "";

  for (let viewRow = 0; viewRow < 8; viewRow += 1) {
    for (let viewCol = 0; viewCol < 8; viewCol += 1) {
      const [row, col] = visualSquare(viewRow, viewCol);
      const name = squareName(row, col);
      const piece = matrix[row][col];
      const square = document.createElement("button");
      square.type = "button";
      square.className = `square ${(row + col) % 2 === 0 ? "light" : "dark"}`;
      square.dataset.square = name;
      square.setAttribute("role", "gridcell");
      square.setAttribute("aria-label", `${piece ? `${piece.color === "w" ? "White" : "Black"} ${piece.type}` : "Empty"} ${name}`);
      if (state.lastMove?.includes(name)) square.classList.add("last-move");
      if (state.selected === name) square.classList.add("selected");
      if (kingSquare === name) square.classList.add("in-check");

      if (piece) {
        const glyph = document.createElement("span");
        glyph.className = `piece ${piece.color === "w" ? "white" : "black"}`;
        glyph.textContent = PIECES[`${piece.color === "w" ? piece.type.toUpperCase() : piece.type}`];
        glyph.draggable = piece.color === game.turn() && !state.busy;
        glyph.dataset.from = name;
        square.append(glyph);
      }
      if (state.targets.includes(name)) {
        const dot = document.createElement("span");
        dot.className = "legal-dot";
        square.append(dot);
      }
      boardElement.append(square);
    }
  }
  renderArrows();
}

function arrowPoints(from, to) {
  const coordinates = (square) => {
    let col = square.charCodeAt(0) - 97;
    let row = 8 - Number(square[1]);
    if (state.flipped) [row, col] = [7 - row, 7 - col];
    return [(col + 0.5) * 100, (row + 0.5) * 100];
  };
  const [x1, y1] = coordinates(from);
  const [x2, y2] = coordinates(to);
  const angle = Math.atan2(y2 - y1, x2 - x1);
  const size = 23;
  const bx = x2 - Math.cos(angle) * size;
  const by = y2 - Math.sin(angle) * size;
  const halfWidth = 12;
  const left = [bx + Math.sin(angle) * halfWidth, by - Math.cos(angle) * halfWidth];
  const right = [bx - Math.sin(angle) * halfWidth, by + Math.cos(angle) * halfWidth];
  return { x1, y1, bx, by, tip: `${x2},${y2} ${left.join(",")} ${right.join(",")}` };
}

function renderArrows() {
  const layer = document.querySelector("#arrow-layer");
  const arrows = [
    ...state.candidates.map((candidate, index) => ({
      from: candidate.pv?.[0]?.from,
      to: candidate.pv?.[0]?.to,
      color: ["#e0a84e", "#6db3cb", "#b687d1"][index] || "#e0a84e",
      width: 13,
    })),
    ...state.userArrows,
  ].filter((arrow) => arrow.from && arrow.to);
  layer.innerHTML = arrows.map((arrow) => {
    const { x1, y1, bx, by, tip } = arrowPoints(arrow.from, arrow.to);
    return `<line x1="${x1}" y1="${y1}" x2="${bx}" y2="${by}" stroke="${arrow.color}" stroke-width="${arrow.width || 12}" stroke-linecap="round" opacity=".82"/><polygon points="${tip}" fill="${arrow.color}" opacity=".88"/>`;
  }).join("");
}

function variationText(pv) {
  const variation = new Chess(game.fen());
  const san = [];
  for (const step of pv || []) {
    try {
      const move = variation.move({ from: step.from, to: step.to, promotion: step.promotion || "q" });
      if (!move) break;
      san.push(move.san);
    } catch {
      break;
    }
  }
  return san.join(" ");
}

function renderCandidates() {
  bestLines.replaceChildren();
  if (!state.candidates.length) {
    const empty = document.createElement("span");
    empty.className = "empty-lines";
    empty.textContent = state.mode === "analysis" ? "Analyze to see candidate moves." : "Analyze a position to see best moves.";
    bestLines.append(empty);
    renderArrows();
    return;
  }
  state.candidates.slice(0, 3).forEach((candidate, index) => {
    const move = candidate.pv?.[0];
    if (!move) return;
    const testBoard = new Chess(game.fen());
    let firstMove;
    try {
      firstMove = testBoard.move({ from: move.from, to: move.to, promotion: move.promotion || "q" });
    } catch {
      return;
    }
    const button = document.createElement("button");
    button.type = "button";
    button.className = "candidate-line";
    button.disabled = state.busy || state.mode !== "analysis";
    button.dataset.from = move.from;
    button.dataset.to = move.to;
    if (move.promotion) button.dataset.promotion = move.promotion;
    button.title = state.mode === "analysis" ? "Play this move on the analysis board" : "Switch to Analysis board to play a suggested move";
    const san = document.createElement("strong");
    san.textContent = `${index + 1}. ${firstMove.san}`;
    const score = document.createElement("span");
    score.className = "candidate-score";
    score.textContent = scoreText(game.turn() === "w" ? candidate.score : -candidate.score);
    const pv = document.createElement("span");
    pv.className = "candidate-pv";
    pv.textContent = variationText(candidate.pv);
    button.append(san, score, pv);
    bestLines.append(button);
  });
  renderArrows();
}

function renderHistory() {
  const history = game.history();
  const list = document.querySelector("#move-list");
  document.querySelector("#move-count").textContent = `${history.length} ${history.length === 1 ? "ply" : "plies"}`;
  if (!history.length) {
    list.innerHTML = '<li class="empty-moves">Your game starts here.</li>';
    return;
  }
  const rows = [];
  for (let i = 0; i < history.length; i += 2) {
    const number = Math.floor(i / 2) + 1;
    const white = history[i];
    const black = history[i + 1];
    rows.push(`<li${i + (black ? 1 : 0) === history.length - 1 ? ' class="current"' : ""}>${number}. ${white}${black ? ` ${black}` : ""}</li>`);
  }
  list.innerHTML = rows.join("");
  list.scrollTop = list.scrollHeight;
}

function renderTurn() {
  const finished = game.isGameOver();
  const isPlayersTurn = game.turn() === state.player;
  const badge = document.querySelector("#turn-badge");
  badge.classList.toggle("is-thinking", state.mode === "play" && !isPlayersTurn && !finished);
  badge.innerHTML = finished
    ? "<span></span> GAME OVER"
    : state.mode === "analysis"
      ? `<span></span> ANALYSIS · ${game.turn() === "w" ? "WHITE" : "BLACK"} TO MOVE`
      : isPlayersTurn
      ? "<span></span> YOUR TURN"
      : "<span></span> DEFFISH THINKING";
  document.querySelector("#game-status").textContent = statusText();
}

function statusText() {
  if (game.isCheckmate()) return `Checkmate. ${game.turn() === "w" ? "Black" : "White"} wins.`;
  if (game.isStalemate()) return "Draw by stalemate.";
  if (game.isThreefoldRepetition()) return "Draw by threefold repetition.";
  if (game.isInsufficientMaterial()) return "Draw by insufficient material.";
  if (game.isDraw()) return "Draw.";
  if (game.isCheck()) return `${game.turn() === "w" ? "White" : "Black"} is in check.`;
  if (state.searchProgress) {
    return `Analyzing · depth ${state.searchProgress.depth}/${state.searchProgress.maxDepth} · ${state.searchProgress.nodes.toLocaleString()} nodes.`;
  }
  if (state.busy) return state.mode === "analysis" ? "Analyzing position…" : "Deffish is thinking…";
  if (state.resultStatus) return state.resultStatus;
  return `${game.turn() === "w" ? "White" : "Black"} to move.`;
}

function scoreText(score) {
  if (Math.abs(score) >= MATE - 1000) {
    const moves = Math.max(1, Math.ceil((MATE - Math.abs(score)) / 2));
    return `${score > 0 ? "Mate" : "Mated"} in ${moves}`;
  }
  return `${score >= 0 ? "+" : ""}${(score / 100).toFixed(1)}`;
}

function evalDescription(score) {
  if (Math.abs(score) > MATE - 1000) return score > 0 ? "Winning by force" : "Losing by force";
  return score > 150 ? "White is better" : score < -150 ? "Black is better" : "Equal";
}

function updateEvaluation(score = 0) {
  const whiteScore = game.turn() === "w" ? score : -score;
  const clamped = Math.max(-1000, Math.min(1000, whiteScore));
  const whiteShare = Math.max(0, Math.min(100, 50 + clamped / 20));
  document.querySelector("#eval-fill").style.height = `${whiteShare}%`;
  document.querySelector(".eval-track").setAttribute("aria-valuenow", String(Math.round(whiteShare)));
  document.querySelector("#eval-label").textContent = scoreText(whiteScore);
  document.querySelector("#eval-number").textContent = scoreText(whiteScore);
  document.querySelector("#eval-description").textContent = evalDescription(whiteScore);
}

async function refreshEvaluation() {
  if (game.isGameOver()) {
    updateEvaluation(game.isCheckmate() ? -MATE : 0);
    return;
  }
  const position = game.fen();
  try {
    const score = await requestEngine("evaluate");
    if (game.fen() === position) updateEvaluation(score);
  } catch (error) {
    document.querySelector("#game-status").textContent = `Evaluation error: ${error.message}`;
  }
}

function render() {
  renderBoard();
  renderHistory();
  renderTurn();
  document.querySelector("#opponent-name").textContent = state.mode === "analysis" ? "Analysis" : "Deffish";
  document.querySelector("#opponent-model").textContent = state.mode === "analysis" ? "Explore both sides" : `Skill ${skillLevel.value} / 20`;
  document.querySelector("#mode-play").classList.toggle("is-active", state.mode === "play");
  document.querySelector("#mode-analysis").classList.toggle("is-active", state.mode === "analysis");
  document.querySelector("#mode-play").setAttribute("aria-pressed", String(state.mode === "play"));
  document.querySelector("#mode-analysis").setAttribute("aria-pressed", String(state.mode === "analysis"));
  document.querySelector("#undo-move").disabled = state.busy || game.history().length === 0;
  document.querySelector("#new-game").disabled = state.busy;
  document.querySelector("#load-position").disabled = state.busy;
  fenInput.disabled = state.busy;
  depthSelect.disabled = state.busy;
  timeSelect.disabled = state.busy;
  skillLevel.disabled = state.busy;
  document.querySelector("#mode-play").disabled = state.busy;
  document.querySelector("#mode-analysis").disabled = state.busy;
  document.querySelector("#flip-board").disabled = state.busy;
  document.querySelector("#draw-arrows").disabled = state.busy;
  document.querySelector("#clear-arrows").disabled = state.busy;
  document.querySelectorAll(".side-choice").forEach((choice) => { choice.disabled = state.busy || state.mode === "analysis"; });
  document.querySelector(".side-settings").hidden = state.mode === "analysis";
  document.querySelector("#draw-arrows").setAttribute("aria-pressed", String(state.drawMode));
  document.querySelector("#draw-arrows").classList.toggle("is-active", state.drawMode);
  analyzeButton.disabled = state.busy;
  if (game.isGameOver() || state.mode === "analysis" && state.busy) analyzeButton.disabled = true;
}

function setSelection(square) {
  const piece = game.get(square);
  if (piece?.color === game.turn() && !state.busy && !game.isGameOver()) {
    state.selected = square;
    state.targets = game.moves({ square, verbose: true }).map((move) => move.to);
  } else {
    state.selected = null;
    state.targets = [];
  }
  renderBoard();
}

function maybePromote(from, to) {
  const piece = game.get(from);
  const targetRow = Number(to[1]);
  if (piece?.type === "p" && (targetRow === 1 || targetRow === 8)) {
    const answer = window.prompt("Promote to queen, rook, bishop, or knight? (q/r/b/n)", "q");
    const selection = (answer || "q").toLowerCase();
    return ["q", "r", "b", "n"].includes(selection) ? selection : "q";
  }
  return undefined;
}

function makePlayerMove(from, to, promotionChoice) {
  if (state.busy || game.isGameOver() || state.mode !== "analysis" && game.turn() !== state.player) return;
  try {
    const specification = { from, to };
    const promotion = promotionChoice || maybePromote(from, to);
    if (promotion) specification.promotion = promotion;
    const move = game.move(specification);
    state.lastMove = [move.from, move.to];
    state.selected = null;
    state.targets = [];
    state.candidates = [];
    state.userArrows = [];
    state.resultStatus = null;
    renderCandidates();
    if (game.isGameOver()) refreshEvaluation();
    render();
    if (!game.isGameOver()) {
      if (state.mode === "analysis") window.setTimeout(analyze, 50);
      else if (game.turn() !== state.player) window.setTimeout(playEngineMove, 80);
    }
  } catch {
    setSelection(to);
  }
}

async function playEngineMove() {
  if (state.busy || game.isGameOver() || game.turn() === state.player) return;
  state.busy = true;
  state.searchProgress = null;
  render();
  try {
    await new Promise((resolve) => window.setTimeout(resolve, 50));
    const result = await requestEngine("search");
    if (!result?.move) return;
    const specification = { from: result.move.from, to: result.move.to };
    if (result.move.promotion) specification.promotion = result.move.promotion;
    const move = game.move(specification);
    state.lastMove = [move.from, move.to];
    updateEvaluation(-result.score);
    state.candidates = [];
    renderCandidates();
    state.resultStatus = `Deffish played ${move.san} · depth ${result.depth} · ${(result.elapsedMs / 1000).toFixed(1)}s`;
  } catch (error) {
    state.resultStatus = `Deffish error: ${error.message}`;
  } finally {
    state.busy = false;
    render();
  }
}

async function analyze() {
  if (state.busy || game.isGameOver()) return;
  state.busy = true;
  state.searchProgress = null;
  analyzeButton.textContent = "Analyzing…";
  render();
  try {
    const result = await requestEngine("search");
    if (!result) {
      state.candidates = [];
      renderCandidates();
      updateEvaluation(0);
    } else {
      state.candidates = result.candidates || [];
      if (!state.candidates.length && result.move) state.candidates = [{ score: result.score, pv: [result.move] }];
      renderCandidates();
      updateEvaluation(result.score);
      state.resultStatus = `Analyzed to depth ${result.depth} · ${result.nodes.toLocaleString()} nodes · ${(result.elapsedMs / 1000).toFixed(1)}s`;
    }
  } catch (error) {
    bestLines.textContent = `Analysis unavailable: ${error.message}`;
    state.resultStatus = `Analysis unavailable: ${error.message}`;
  } finally {
    state.busy = false;
    analyzeButton.textContent = "Analyze position";
    renderCandidates();
    render();
  }
}

boardElement.addEventListener("click", (event) => {
  if (event.button !== 0) return;
  if (state.consumeClick) {
    state.consumeClick = false;
    return;
  }
  const square = event.target.closest("[data-square]")?.dataset.square;
  if (!square || state.busy) return;
  if (state.drawMode) {
    if (!state.arrowStart) state.arrowStart = square;
    else {
      if (state.arrowStart !== square) state.userArrows.push({ from: state.arrowStart, to: square, color: "#e2594b" });
      state.arrowStart = null;
    }
    renderArrows();
    return;
  }
  if (state.mode !== "analysis" && game.turn() !== state.player) return;
  if (state.selected && state.targets.includes(square)) makePlayerMove(state.selected, square);
  else setSelection(square);
});
boardElement.addEventListener("dragstart", (event) => {
  const from = event.target.dataset.from;
  if (!from || state.busy || state.mode !== "analysis" && game.turn() !== state.player) {
    event.preventDefault();
    return;
  }
  event.dataTransfer.setData("text/plain", from);
});
boardElement.addEventListener("dragover", (event) => {
  if (event.target.closest("[data-square]")) event.preventDefault();
});
boardElement.addEventListener("drop", (event) => {
  event.preventDefault();
  const from = event.dataTransfer.getData("text/plain");
  const to = event.target.closest("[data-square]")?.dataset.square;
  if (from && to) makePlayerMove(from, to);
});

boardElement.addEventListener("contextmenu", (event) => event.preventDefault());
boardElement.addEventListener("pointerdown", (event) => {
  if (state.busy || state.drawMode || event.button !== 2 && !(event.button === 0 && event.shiftKey)) return;
  const square = event.target.closest("[data-square]")?.dataset.square;
  if (!square) return;
  event.preventDefault();
  state.pointerArrow = {
    from: square,
    color: event.altKey ? "#6db3cb" : event.shiftKey ? "#76b95b" : "#e2594b",
    button: event.button,
  };
});
window.addEventListener("pointerup", (event) => {
  if (!state.pointerArrow) return;
  event.preventDefault();
  const start = state.pointerArrow;
  state.pointerArrow = null;
  state.consumeClick = start.button === 0;
  const square = document.elementFromPoint(event.clientX, event.clientY)?.closest("[data-square]")?.dataset.square;
  if (square && square !== start.from) {
    state.userArrows.push({ from: start.from, to: square, color: start.color });
    renderArrows();
  }
});
window.addEventListener("pointercancel", () => { state.pointerArrow = null; });

bestLines.addEventListener("click", (event) => {
  const line = event.target.closest(".candidate-line");
  if (line && state.mode === "analysis") {
    makePlayerMove(line.dataset.from, line.dataset.to, line.dataset.promotion);
  }
});

function resetAnalysis() {
  state.candidates = [];
  state.userArrows = [];
  state.arrowStart = null;
  state.selected = null;
  state.targets = [];
  state.searchProgress = null;
  state.resultStatus = null;
  renderCandidates();
}

function setMode(mode) {
  if (state.busy || state.mode === mode) return;
  state.mode = mode;
  state.drawMode = false;
  resetAnalysis();
  render();
  if (mode === "analysis") window.setTimeout(analyze, 50);
  else if (!game.isGameOver() && game.turn() !== state.player) window.setTimeout(playEngineMove, 80);
  else refreshEvaluation();
}

document.querySelector("#mode-play").addEventListener("click", () => setMode("play"));
document.querySelector("#mode-analysis").addEventListener("click", () => setMode("analysis"));
document.querySelector("#draw-arrows").addEventListener("click", () => {
  state.drawMode = !state.drawMode;
  state.arrowStart = null;
  render();
});
document.querySelector("#clear-arrows").addEventListener("click", () => {
  state.userArrows = [];
  state.arrowStart = null;
  renderArrows();
});
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && state.drawMode) {
    state.drawMode = false;
    state.arrowStart = null;
    render();
  }
});

document.querySelector("#new-game").addEventListener("click", () => {
  if (state.busy) return;
  game.reset();
  state.startFen = game.fen();
  state.lastMove = null;
  state.drawMode = false;
  resetAnalysis();
  updateEvaluation(0);
  render();
  if (state.mode === "analysis") window.setTimeout(analyze, 50);
  else if (state.player === "b") window.setTimeout(playEngineMove, 80);
  else refreshEvaluation();
});
document.querySelector("#load-position").addEventListener("click", () => {
  if (state.busy) return;
  try {
    const position = new Chess(fenInput.value.trim());
    game.load(position.fen());
    state.startFen = game.fen();
    state.lastMove = null;
    resetAnalysis();
    fenMessage.textContent = `Position loaded. ${game.turn() === "w" ? "White" : "Black"} to move.`;
    render();
    if (game.isGameOver()) refreshEvaluation();
    else if (state.mode === "analysis") window.setTimeout(analyze, 50);
    else if (game.turn() !== state.player) window.setTimeout(playEngineMove, 80);
    else refreshEvaluation();
  } catch (error) {
    fenMessage.textContent = `Invalid FEN: ${error.message}`;
  }
});
document.querySelector("#undo-move").addEventListener("click", () => {
  if (state.busy || !game.history().length) return;
  game.undo();
  if (state.mode === "play" && game.turn() !== state.player && game.history().length) game.undo();
  state.lastMove = null;
  resetAnalysis();
  render();
  if (state.mode === "analysis") window.setTimeout(analyze, 50);
  else if (game.turn() !== state.player) window.setTimeout(playEngineMove, 80);
  else refreshEvaluation();
});
document.querySelector("#flip-board").addEventListener("click", () => {
  state.flipped = !state.flipped;
  renderBoard();
});
document.querySelectorAll(".side-choice").forEach((button) => {
  button.addEventListener("click", () => {
    state.player = button.dataset.side;
    state.flipped = state.player === "b";
    document.querySelectorAll(".side-choice").forEach((choice) => choice.classList.toggle("is-active", choice === button));
    game.reset();
    state.startFen = game.fen();
    state.lastMove = null;
    resetAnalysis();
    updateEvaluation(0);
    render();
    if (state.player === "b" && state.mode === "play") window.setTimeout(playEngineMove, 80);
    else if (state.mode === "analysis") window.setTimeout(analyze, 50);
    else refreshEvaluation();
  });
});
depthSelect.addEventListener("change", () => {
  document.querySelector("#depth-note").textContent = `MAX ${depthSelect.value}`;
});
skillLevel.addEventListener("input", () => {
  document.querySelector("#skill-note").textContent = `${skillLevel.value} / 20`;
  if (state.mode === "play") document.querySelector("#opponent-model").textContent = `Skill ${skillLevel.value} / 20`;
});
timeSelect.addEventListener("change", () => {
  document.querySelector("#time-note").textContent = `${timeSelect.value} SEC`;
});
analyzeButton.addEventListener("click", analyze);

updateEvaluation(0);
render();
refreshEvaluation();
