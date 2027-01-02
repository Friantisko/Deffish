import { Chess } from "./vendor/chess.js";

const PIECES = {
  K: "♔", Q: "♕", R: "♖", B: "♗", N: "♘", P: "♙",
  k: "♚", q: "♛", r: "♜", b: "♝", n: "♞", p: "♟",
};
const boardElement = document.querySelector("#board");
const game = new Chess();
const state = {
  player: "w",
  flipped: false,
  selected: null,
  targets: [],
  lastMove: null,
  mode: "play",
  analysisSource: "start",
  analysisStarted: false,
  editorBoard: null,
  editorTurn: "w",
  editorTool: "move",
  editorPiece: null,
  editorFrom: null,
  evalHidden: false,
  candidates: [],
  userArrows: [],
  drawMode: false,
  arrowStart: null,
  pointerArrow: null,
  consumeClick: false,
  startFen: game.fen(),
  searchProgress: null,
  liveStats: null,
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
const editorTurn = document.querySelector("#editor-turn");
const palette = document.querySelector("#piece-palette");
const engineWorker = new Worker("./engine-worker.js", { type: "module" });
const engineRequests = new Map();
const openingsByFen = new Map();
const openingsByHistory = new Map();
let openingLoadError = null;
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
    state.liveStats = progress;
    updateEvaluation(progress.score);
    renderLiveStats();
    if (state.mode === "analysis") {
      state.candidates = progress.candidates || [];
      renderCandidates();
    }
    if (state.mode === "play") {
      state.candidates = [];
      renderArrows();
    }
    renderTurn();
    return;
  }
  engineRequests.delete(id);
  state.searchProgress = null;
  if (error) request.reject(new Error(error));
  else {
    if (result?.score) {
      state.liveStats = result;
      updateEvaluation(result.score);
      renderLiveStats();
    }
    request.resolve(result);
  }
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

function startPositionEditor() {
  state.editorBoard = game.board().map((rank) => rank.map((piece) =>
    piece ? { type: piece.type, color: piece.color } : null));
  state.editorTurn = game.turn();
  state.editorTool = "move";
  state.editorPiece = null;
  state.editorFrom = null;
  editorTurn.value = state.editorTurn;
  const rights = game.fen().split(/\s+/)[2];
  document.querySelectorAll("[data-castle]").forEach((input) => {
    input.checked = rights.includes(input.dataset.castle);
  });
}

function renderPalette() {
  const options = [
    { key: "move", label: "Move", text: "↔" },
    { key: "erase", label: "Erase", text: "×" },
    ...["w", "b"].flatMap((color) => ["k", "q", "r", "b", "n", "p"].map((type) => ({
      key: `${color}${type}`,
      label: `${color === "w" ? "White" : "Black"} ${type.toUpperCase()}`,
      text: PIECES[color === "w" ? type.toUpperCase() : type],
      color,
    }))),
  ];
  palette.replaceChildren();
  options.forEach((option) => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = `palette-piece${option.color ? ` ${option.color === "w" ? "white" : "black"}` : ""}`;
    button.textContent = option.text;
    button.title = option.label;
    button.setAttribute("aria-label", option.label);
    button.setAttribute("aria-pressed", String(
      state.editorTool === option.key || option.color && state.editorTool === "place" &&
      state.editorPiece?.color === option.color && state.editorPiece?.type === option.key[1],
    ));
    button.addEventListener("click", () => {
      state.editorFrom = null;
      if (option.key === "move") {
        state.editorTool = "move";
        state.editorPiece = null;
      } else if (option.key === "erase") {
        state.editorTool = "erase";
        state.editorPiece = null;
      } else {
        state.editorTool = "place";
        state.editorPiece = { type: option.key[1], color: option.color };
      }
      renderPalette();
      renderBoard();
    });
    palette.append(button);
  });
}

function editorClickSquare(square) {
  const row = 8 - Number(square[1]);
  const col = square.charCodeAt(0) - 97;
  const piece = state.editorBoard[row][col];
  if (state.editorTool === "erase") {
    state.editorBoard[row][col] = null;
  } else if (state.editorTool === "place") {
    state.editorBoard[row][col] = { ...state.editorPiece };
  } else if (!state.editorFrom && piece) {
    state.editorFrom = square;
    state.editorPiece = { ...piece };
  } else if (state.editorFrom) {
    const [fromRow, fromCol] = [8 - Number(state.editorFrom[1]), state.editorFrom.charCodeAt(0) - 97];
    if (state.editorFrom !== square) {
      state.editorBoard[row][col] = state.editorPiece;
      state.editorBoard[fromRow][fromCol] = null;
    }
    state.editorFrom = null;
    state.editorPiece = null;
  }
  renderBoard();
}

function buildEditorFen() {
  const kings = { w: 0, b: 0 };
  const ranks = state.editorBoard.map((rank, rankIndex) => {
    let fenRank = "";
    let empty = 0;
    rank.forEach((piece, col) => {
      if (!piece) {
        empty += 1;
        return;
      }
      if (empty) {
        fenRank += empty;
        empty = 0;
      }
      if (piece.type === "k") kings[piece.color] += 1;
      if (piece.type === "p" && (rankIndex === 0 || rankIndex === 7)) {
        throw new Error("Pawns cannot be placed on the first or eighth rank.");
      }
      fenRank += piece.color === "w" ? piece.type.toUpperCase() : piece.type;
    });
    if (empty) fenRank += empty;
    return fenRank;
  });
  if (kings.w !== 1 || kings.b !== 1) throw new Error("The position must contain exactly one king of each color.");
  const requestedRights = [...document.querySelectorAll("[data-castle]:checked")].map((input) => input.dataset.castle);
  const rights = requestedRights.filter((right) => {
    const white = right === right.toUpperCase();
    const row = white ? 7 : 0;
    const king = state.editorBoard[row][4];
    const rook = state.editorBoard[row][right.toLowerCase() === "k" ? 7 : 0];
    return king?.type === "k" && king.color === (white ? "w" : "b") &&
      rook?.type === "r" && rook.color === (white ? "w" : "b");
  });
  if (rights.length !== requestedRights.length) {
    throw new Error("Castling needs the matching king and rook on their original squares.");
  }
  return `${ranks.join("/")} ${state.editorTurn} ${rights.join("") || "-"} - 0 1`;
}

function loadAnalysisPosition() {
  if (state.analysisSource === "start") {
    game.reset();
  } else if (state.analysisSource === "fen") {
    game.load(fenInput.value.trim());
  } else {
    game.load(buildEditorFen());
  }
  state.startFen = game.fen();
  game.reset();
  game.load(state.startFen);
  state.lastMove = null;
  state.selected = null;
  state.targets = [];
  state.userArrows = [];
  state.candidates = [];
  state.resultStatus = null;
}

function squareName(row, col) {
  return `${"abcdefgh"[col]}${8 - row}`;
}

function visualSquare(row, col) {
  return state.flipped ? [7 - row, 7 - col] : [row, col];
}

function renderBoard() {
  const isEditing = state.mode === "analysis" && state.analysisSource === "editor" && !state.analysisStarted;
  const matrix = isEditing ? state.editorBoard : game.board();
  const turn = isEditing ? state.editorTurn : game.turn();
  const inCheckKing = !isEditing && game.isCheck() ? game.board().flat().findIndex((piece) => piece?.type === "k" && piece.color === turn) : -1;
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
      const pieceColor = piece && (piece.color || (piece === piece.toUpperCase() ? "w" : "b"));
      const pieceType = piece && (piece.type || piece.toLowerCase());
      const square = document.createElement("button");
      square.type = "button";
      square.className = `square ${(row + col) % 2 === 0 ? "light" : "dark"}`;
      square.dataset.square = name;
      square.setAttribute("role", "gridcell");
      square.setAttribute("aria-label", `${piece ? `${pieceColor === "w" ? "White" : "Black"} ${pieceType}` : "Empty"} ${name}`);
      if (state.lastMove?.includes(name)) square.classList.add("last-move");
      if (state.selected === name) square.classList.add("selected");
      if (state.editorFrom === name) square.classList.add("selected");
      if (kingSquare === name) square.classList.add("in-check");

      if (piece) {
        const glyph = document.createElement("span");
        glyph.className = `piece ${pieceColor === "w" ? "white" : "black"}`;
        glyph.textContent = PIECES[`${pieceColor === "w" ? pieceType.toUpperCase() : pieceType}`];
        glyph.draggable = !state.busy && (isEditing || pieceColor === turn);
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
    ...(state.mode === "analysis" ? state.candidates : []).map((candidate, index) => ({
      from: candidate.pv?.[0]?.from,
      to: candidate.pv?.[0]?.to,
      color: ["#e0a84e", "#6db3cb", "#b687d1", "#83bb75", "#df7f8e"][index] || "#e0a84e",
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
  if (state.mode !== "analysis" || !state.analysisStarted) {
    const empty = document.createElement("span");
    empty.className = "empty-lines";
    empty.textContent = state.mode === "analysis" ? "Choose a start position and analyze." : "";
    if (empty.textContent) bestLines.append(empty);
    renderArrows();
    return;
  }
  if (!state.candidates.length) {
    const empty = document.createElement("span");
    empty.className = "empty-lines";
    empty.textContent = state.mode === "analysis" ? "Analyze to see candidate moves." : "Analyze a position to see best moves.";
    bestLines.append(empty);
    renderArrows();
    return;
  }
  state.candidates.slice(0, 5).forEach((candidate, index) => {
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
    san.textContent = `${game.turn() === "w" ? "1." : "1..."} ${firstMove.san}`;
    const score = document.createElement("span");
    score.className = "candidate-score";
    score.textContent = scoreText(candidate.score);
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
  if (state.mode === "analysis" && state.analysisSource === "editor" && !state.analysisStarted) {
    document.querySelector("#turn-badge").classList.remove("is-thinking");
    document.querySelector("#turn-badge").innerHTML = `<span></span> SETUP · ${state.editorTurn === "w" ? "WHITE" : "BLACK"} TO MOVE`;
    document.querySelector("#game-status").textContent = state.editorFrom
      ? "Choose a square to place the selected piece."
      : "Set up the position, then analyze.";
    return;
  }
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
  if (state.mode === "analysis" && !state.analysisStarted && state.analysisSource !== "editor") {
    return "Choose a starting position, then analyze.";
  }
  if (game.isCheckmate()) return `Checkmate. ${game.turn() === "w" ? "Black" : "White"} wins.`;
  if (game.isStalemate()) return "Draw by stalemate.";
  if (game.isThreefoldRepetition()) return "Draw by threefold repetition.";
  if (game.isInsufficientMaterial()) return "Draw by insufficient material.";
  if (game.isDraw()) return "Draw.";
  if (state.searchProgress) {
    return `Analyzing · depth ${state.searchProgress.depth}/${state.searchProgress.maxDepth} · ${state.searchProgress.nodes.toLocaleString()} nodes.`;
  }
  if (state.busy) return state.mode === "analysis" ? "Analyzing position…" : "Deffish is thinking…";
  if (state.resultStatus) return state.resultStatus;
  if (game.isCheck()) return `${game.turn() === "w" ? "White" : "Black"} is in check.`;
  return `${game.turn() === "w" ? "White" : "Black"} to move.`;
}

function scoreText(score) {
  if (score?.type === "mate") {
    const moves = Math.abs(score.value);
    return `${score.winning ? "+" : "-"}M${moves}`;
  }
  const cp = typeof score === "number" ? score : score?.value ?? 0;
  const pawns = cp / 100;
  return `${pawns > 0 ? "+" : ""}${pawns.toFixed(1)}`;
}

function normalizedOpeningFen(fen) {
  return fen.trim().split(/\s+/).slice(0, 4).join(" ");
}

function rememberOpening(index, key, opening) {
  const previous = index.get(key);
  if (!previous || opening.ply > previous.ply) index.set(key, opening);
}

async function loadOpeningDatabase() {
  const response = await fetch("./openings.tsv");
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const lines = (await response.text()).trim().split(/\r?\n/);
  if (lines.shift() !== "eco\tname\tmoves") {
    throw new Error("Opening database has an invalid format.");
  }

  for (const line of lines) {
    const [eco, name, moves] = line.split("\t");
    if (!eco || !name || !moves) throw new Error("Opening database contains an incomplete entry.");
    const position = new Chess();
    const moveHistory = [];
    for (const san of moves.split(/\s+/)) {
      const move = position.move(san);
      if (!move) throw new Error(`Invalid opening move in ${eco} ${name}.`);
      moveHistory.push(`${move.from}${move.to}${move.promotion || ""}`);
    }
    const opening = { eco, name, ply: moveHistory.length };
    rememberOpening(openingsByFen, normalizedOpeningFen(position.fen()), opening);
    rememberOpening(openingsByHistory, moveHistory.join(" "), opening);
  }
}

function findCurrentOpening() {
  if (!openingsByFen.size) return null;
  const position = new Chess(state.startFen);
  let opening = openingsByFen.get(normalizedOpeningFen(position.fen())) || null;
  const standardStart = normalizedOpeningFen(state.startFen) === normalizedOpeningFen(new Chess().fen());
  const history = [];
  for (const move of game.history({ verbose: true })) {
    position.move({ from: move.from, to: move.to, promotion: move.promotion });
    history.push(`${move.from}${move.to}${move.promotion || ""}`);
    opening = openingsByFen.get(normalizedOpeningFen(position.fen())) ||
      (standardStart ? openingsByHistory.get(history.join(" ")) : null) ||
      opening;
  }
  return opening;
}

function evalDescription(score) {
  if (score?.type === "mate") return score.winning ? "White mates" : "Black mates";
  const cp = typeof score === "number" ? score : score?.value ?? 0;
  return cp > 150 ? "White is better" : cp < -150 ? "Black is better" : "Equal";
}

function updateEvaluation(whiteScore = { type: "cp", value: 0 }) {
  const isMate = whiteScore?.type === "mate";
  const cp = typeof whiteScore === "number" ? whiteScore : whiteScore?.value ?? 0;
  const whiteShare = isMate
    ? whiteScore.winning ? 100 : 0
    : 50 + 50 * Math.tanh(cp / 400);
  document.querySelector("#eval-fill").style.height = `${whiteShare}%`;
  document.querySelector(".eval-track").setAttribute("aria-valuenow", String(Math.round(whiteShare)));
  document.querySelector("#eval-label").textContent = scoreText(whiteScore);
  document.querySelector("#eval-number").textContent = scoreText(whiteScore);
  document.querySelector("#eval-description").textContent = evalDescription(whiteScore);
}

function renderLiveStats() {
  const live = state.liveStats;
  document.querySelector("#live-eval").textContent = live?.score ? scoreText(live.score) : "0.0";
  document.querySelector("#live-depth").textContent = Number.isFinite(live?.depth) ? String(live.depth) : "—";
  document.querySelector("#live-nps").textContent = Number.isFinite(live?.nps) && live.nps > 0
    ? live.nps.toLocaleString()
    : "—";
  document.querySelector("#live-pv").textContent = live?.candidates?.[0]?.pv?.length
    ? variationText(live.candidates[0].pv)
    : "—";
}

async function refreshEvaluation() {
  if (state.mode !== "play") return;
  if (game.isGameOver()) {
    updateEvaluation(game.isCheckmate()
      ? { type: "mate", value: 0, winning: game.turn() === "b" }
      : { type: "cp", value: 0 });
    return;
  }
  const position = game.fen();
  try {
    const score = await requestEngine("evaluate");
    if (state.mode === "play" && game.fen() === position) updateEvaluation(score);
  } catch (error) {
    document.querySelector("#game-status").textContent = `Evaluation error: ${error.message}`;
  }
}

function render() {
  renderBoard();
  renderHistory();
  renderTurn();
  const openingLabel = document.querySelector("#opening-label");
  const opening = findCurrentOpening();
  openingLabel.textContent = openingLoadError
    ? "Opening names unavailable"
    : opening ? `${opening.eco} · ${opening.name}` : "";
  openingLabel.title = openingLoadError ? openingLoadError.message : "";
  document.querySelector("#opponent-name").textContent = state.mode === "analysis" ? "Analysis" : "Deffish";
  document.querySelector("#opponent-model").textContent = state.mode === "analysis" ? "Explore both sides" : `Skill ${skillLevel.value} / 20`;
  document.querySelector("#mode-play").classList.toggle("is-active", state.mode === "play");
  document.querySelector("#mode-analysis").classList.toggle("is-active", state.mode === "analysis");
  document.querySelector("#mode-play").setAttribute("aria-pressed", String(state.mode === "play"));
  document.querySelector("#mode-analysis").setAttribute("aria-pressed", String(state.mode === "analysis"));
  document.querySelector("#undo-move").disabled = state.busy || game.history().length === 0;
  document.querySelector("#new-game").disabled = state.busy;
  fenInput.disabled = state.busy;
  depthSelect.disabled = state.busy;
  timeSelect.disabled = state.busy;
  skillLevel.disabled = state.busy;
  document.querySelector("#mode-play").disabled = state.busy;
  document.querySelector("#mode-analysis").disabled = state.busy;
  document.querySelector("#flip-board").disabled = state.busy;
  document.querySelector("#draw-arrows").disabled = state.busy;
  document.querySelector("#clear-arrows").disabled = state.busy;
  document.querySelectorAll(".play-only").forEach((element) => { element.hidden = state.mode !== "play"; });
  document.querySelectorAll(".analysis-only").forEach((element) => { element.hidden = state.mode !== "analysis"; });
  document.querySelector("#analysis-setup").hidden = state.mode !== "analysis";
  document.querySelector("#fen-source").hidden = state.analysisSource !== "fen";
  document.querySelector("#editor-source").hidden = state.analysisSource !== "editor";
  document.querySelector(".eval-track").hidden = state.mode === "play" && state.evalHidden;
  document.querySelector("#toggle-eval").textContent = state.evalHidden ? "Show bar" : "Hide bar";
  document.querySelector("#toggle-eval").setAttribute("aria-pressed", String(state.evalHidden));
  document.querySelectorAll(".side-choice").forEach((choice) => { choice.disabled = state.busy; });
  document.querySelector("#analyze").textContent = state.busy ? "Analyzing…" : "Analyze position";
  document.querySelector("#new-game").innerHTML = state.mode === "analysis" ? "Reset position" : "<span>＋</span> New game";
  document.querySelector("#draw-arrows").setAttribute("aria-pressed", String(state.drawMode));
  document.querySelector("#draw-arrows").classList.toggle("is-active", state.drawMode);
  analyzeButton.disabled = state.busy;
  if (game.isGameOver() && state.analysisStarted) analyzeButton.disabled = true;
  document.querySelectorAll(".source-choice").forEach((control) => { control.disabled = state.busy; });
  document.querySelectorAll(".palette-piece, [data-castle], #editor-turn").forEach((control) => {
    control.disabled = state.busy || state.analysisStarted || state.analysisSource !== "editor";
  });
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
    state.analysisStarted = true;
    renderCandidates();
    if (game.isGameOver()) refreshEvaluation();
    render();
    if (!game.isGameOver()) {
      if (state.mode === "analysis") window.setTimeout(runAnalysis, 50);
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
    updateEvaluation(result.score);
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
  if (state.busy || state.mode !== "analysis") return;
  if (!state.analysisStarted) {
    try {
      loadAnalysisPosition();
      state.analysisStarted = true;
      state.editorFrom = null;
      state.editorPiece = null;
      state.resultStatus = null;
      fenMessage.textContent = "";
      render();
    } catch (error) {
      state.resultStatus = `Invalid position: ${error.message}`;
      fenMessage.textContent = error.message;
      render();
      return;
    }
  }
  await runAnalysis();
}

async function runAnalysis() {
  if (state.busy || state.mode !== "analysis" || game.isGameOver()) {
    if (game.isGameOver()) {
      state.candidates = [];
      state.resultStatus = statusText();
      renderCandidates();
      render();
    }
    return;
  }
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
  if (state.mode === "analysis" && state.analysisSource === "editor" && !state.analysisStarted) {
    editorClickSquare(square);
    return;
  }
  if (state.mode === "analysis" && !state.analysisStarted) return;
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
  const isEditor = state.mode === "analysis" && state.analysisSource === "editor" && !state.analysisStarted;
  if (!from || state.busy || !isEditor && state.mode !== "analysis" && game.turn() !== state.player ||
      state.mode === "analysis" && !isEditor && !state.analysisStarted) {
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
  if (from && to && state.mode === "analysis" && state.analysisSource === "editor" && !state.analysisStarted) {
    const [fromRow, fromCol] = [8 - Number(from[1]), from.charCodeAt(0) - 97];
    state.editorFrom = from;
    state.editorPiece = state.editorBoard[fromRow][fromCol];
    state.editorTool = "move";
    editorClickSquare(to);
  } else if (from && to && (state.mode !== "analysis" || state.analysisStarted)) {
    makePlayerMove(from, to);
  }
});

boardElement.addEventListener("contextmenu", (event) => event.preventDefault());
boardElement.addEventListener("pointerdown", (event) => {
  if (state.mode !== "play" || state.busy || state.drawMode || event.button !== 2 && !(event.button === 0 && event.shiftKey)) return;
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
  state.liveStats = null;
  state.resultStatus = null;
  state.analysisStarted = false;
  state.editorFrom = null;
  renderLiveStats();
  renderCandidates();
}

function setMode(mode) {
  if (state.busy || state.mode === mode) return;
  state.mode = mode;
  state.drawMode = false;
  state.evalHidden = false;
  game.reset();
  state.startFen = game.fen();
  state.lastMove = null;
  state.analysisSource = "start";
  state.editorBoard = null;
  resetAnalysis();
  updateSourceSelection();
  updateEvaluation(0);
  renderPalette();
  render();
  if (mode === "play" && state.player === "b") window.setTimeout(playEngineMove, 80);
  else if (mode === "play") refreshEvaluation();
}

function chooseAnalysisSource(source) {
  if (state.busy) return;
  state.analysisSource = source;
  state.drawMode = false;
  resetAnalysis();
  if (source === "start") {
    game.reset();
    state.startFen = game.fen();
    state.lastMove = null;
  } else if (source === "fen") {
    game.reset();
    state.startFen = game.fen();
    state.lastMove = null;
  } else if (source === "editor") {
    game.reset();
    state.startFen = game.fen();
    state.lastMove = null;
    startPositionEditor();
  }
  updateSourceSelection();
  updateEvaluation(0);
  renderPalette();
  render();
}

function updateSourceSelection() {
  document.querySelectorAll(".source-choice").forEach((button) => {
    const active = button.dataset.source === state.analysisSource;
    button.classList.toggle("is-active", active);
    button.setAttribute("aria-pressed", String(active));
  });
}

document.querySelector("#mode-play").addEventListener("click", () => setMode("play"));
document.querySelector("#mode-analysis").addEventListener("click", () => setMode("analysis"));
document.querySelectorAll(".source-choice").forEach((button) => {
  button.addEventListener("click", () => chooseAnalysisSource(button.dataset.source));
});
document.querySelector("#editor-turn").addEventListener("change", (event) => {
  state.editorTurn = event.target.value;
  render();
});
document.querySelector("#toggle-eval").addEventListener("click", () => {
  state.evalHidden = !state.evalHidden;
  render();
});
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
  if (state.mode === "analysis") {
    chooseAnalysisSource("start");
    return;
  }
  game.reset();
  state.startFen = game.fen();
  state.lastMove = null;
  state.drawMode = false;
  resetAnalysis();
  updateEvaluation(0);
  render();
  if (state.player === "b") window.setTimeout(playEngineMove, 80);
  else refreshEvaluation();
});

document.querySelector("#undo-move").addEventListener("click", () => {
  if (state.busy || !game.history().length) return;
  game.undo();
  if (state.mode === "play" && game.turn() !== state.player && game.history().length) game.undo();
  state.lastMove = null;
  if (state.mode === "analysis") {
    state.candidates = [];
    state.resultStatus = null;
    renderCandidates();
  }
  render();
  if (state.mode === "analysis") window.setTimeout(runAnalysis, 50);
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
    if (state.player === "b") window.setTimeout(playEngineMove, 80);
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

startPositionEditor();
renderPalette();
updateEvaluation(0);
render();
refreshEvaluation();
loadOpeningDatabase()
  .then(() => render())
  .catch((error) => {
    openingLoadError = error;
    render();
  });
