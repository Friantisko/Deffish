import { Chess } from "chess.js";

const PIECES = {
  K: "♔", Q: "♕", R: "♖", B: "♗", N: "♘", P: "♙",
  k: "♚", q: "♛", r: "♜", b: "♝", n: "♞", p: "♟",
};
const VALUES = { p: 100, n: 320, b: 335, r: 500, q: 900, k: 0 };
const MATE = 100000;
const boardElement = document.querySelector("#board");
const game = new Chess();
const state = {
  player: "w",
  flipped: false,
  selected: null,
  targets: [],
  lastMove: null,
  hint: null,
  model: "v2",
  modelReady: false,
  strongModelReady: false,
  busy: false,
};

const modelSelect = document.querySelector("#model-select");
const depthSelect = document.querySelector("#depth-select");
const analyzeButton = document.querySelector("#analyze");
const fenInput = document.querySelector("#fen-input");
const fenMessage = document.querySelector("#fen-message");
const engineWorker = new Worker("./engine-worker.js", { type: "module" });
const engineRequests = new Map();
let nextRequestId = 1;

engineWorker.addEventListener("message", (event) => {
  const { id, type, result, error } = event.data;
  if (type === "ready") {
    state.modelReady = true;
    modelSelect.querySelector('[value="v2"]').textContent = "Chess Engine V2 · ONNX ready";
    document.querySelector(".field-hint").textContent = "Chess Engine V2 runs locally in your browser.";
    render();
    if (!game.isGameOver() && game.turn() !== state.player) window.setTimeout(playEngineMove, 80);
    else refreshEvaluation();
    return;
  }
  if (type === "load-error") {
    const option = modelSelect.querySelector('[value="v2"]');
    option.textContent = "Chess Engine V2 · unavailable";
    option.disabled = true;
    document.querySelector(".field-hint").textContent = `Chess Engine V2 unavailable: ${error}`;
    if (state.model === "v2") {
      state.model = "classical";
      modelSelect.value = "classical";
    }
    render();
    if (!game.isGameOver() && game.turn() !== state.player) window.setTimeout(playEngineMove, 80);
    return;
  }
  const request = engineRequests.get(id);
  if (!request) return;
  engineRequests.delete(id);
  if (error) request.reject(new Error(error));
  else request.resolve(result);
});

engineWorker.addEventListener("error", (event) => {
  document.querySelector(".field-hint").textContent = `Engine worker error: ${event.message}`;
  for (const request of engineRequests.values()) request.reject(new Error(event.message));
  engineRequests.clear();
  if (state.model === "v2") {
    const option = modelSelect.querySelector('[value="v2"]');
    option.textContent = "Chess Engine V2 · unavailable";
    option.disabled = true;
    state.model = "classical";
    modelSelect.value = "classical";
    render();
    if (!game.isGameOver() && game.turn() !== state.player) window.setTimeout(playEngineMove, 80);
  }
});

function requestEngine(action, fen = game.fen(), depth = Number(depthSelect.value)) {
  return new Promise((resolve, reject) => {
    const id = nextRequestId++;
    engineRequests.set(id, { resolve, reject });
    engineWorker.postMessage({ id, action, fen, mode: state.model, depth });
  });
}

function getModelLabel(mode = state.model) {
  return ({
    classical: "Classical model",
    neural: "StrongChessNet model",
    hybrid: "StrongChessNet hybrid",
    v2: "Chess Engine V2 · ONNX",
  })[mode];
}

function squareName(row, col) {
  return `${"abcdefgh"[col]}${8 - row}`;
}

function visualSquare(row, col) {
  return state.flipped ? [7 - row, 7 - col] : [row, col];
}

function renderBoard() {
  const matrix = game.board();
  const selectedPiece = state.selected ? game.get(state.selected) : null;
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
      if (state.hint?.includes(name)) square.classList.add("selected");
      boardElement.append(square);
    }
  }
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
  badge.classList.toggle("is-thinking", !isPlayersTurn && !finished);
  badge.innerHTML = finished
    ? "<span></span> GAME OVER"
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
  if (state.busy) return "Deffish is considering its move…";
  return `${game.turn() === "w" ? "White" : "Black"} to move. Good luck.`;
}

function staticEvaluation() {
  const fen = game.fen().split(" ");
  const turn = fen[1] === "w" ? "w" : "b";
  let whiteScore = 0;
  const matrix = game.board();
  for (let row = 0; row < 8; row += 1) {
    for (let col = 0; col < 8; col += 1) {
      const piece = matrix[row][col];
      if (!piece) continue;
      let value = VALUES[piece.type];
      const rank = 7 - row;
      if (piece.type === "p") {
        value += (piece.color === "w" ? rank : 7 - rank) * 7;
        if (col >= 2 && col <= 5) value += 4;
      } else if (piece.type === "n" || piece.type === "b") {
        const center = 7 - Math.abs(col * 2 - 7) / 2 - Math.abs(row * 2 - 7) / 2;
        value += Math.trunc(center * (piece.type === "n" ? 8 : 4));
      } else if (piece.type === "r" && ((piece.color === "w" && rank === 6) || (piece.color === "b" && rank === 1))) {
        value += 12;
      }
      whiteScore += piece.color === "w" ? value : -value;
    }
  }
  return turn === "w" ? whiteScore : -whiteScore;
}

function scoreText(score, mode) {
  if (Math.abs(score) >= MATE - 1000) {
    const moves = Math.max(1, Math.ceil((MATE - Math.abs(score)) / 2));
    return `${score > 0 ? "Mate" : "Mated"} in ${moves}`;
  }
  if (mode === "neural") return `${score >= 0 ? "+" : ""}${Math.round(score)} cp`;
  if (mode === "hybrid") return `${score >= 0 ? "+" : ""}${(score / 100).toFixed(1)}`;
  return `${score >= 0 ? "+" : ""}${(score / 100).toFixed(1)}`;
}

function evalDescription(score, mode) {
  if (Math.abs(score) > MATE - 1000) return score > 0 ? "Winning by force" : "Losing by force";
  if (mode === "neural") return score > 90 ? "Model favors side to move" : score < -90 ? "Model favors opponent" : "Model sees an even position";
  return score > 150 ? "Advantage, side to move" : score < -150 ? "Advantage, opponent" : "Even position";
}

function updateEvaluation(score = 0, mode = state.model) {
  const whiteScore = game.turn() === "w" ? score : -score;
  const clamped = Math.max(-1000, Math.min(1000, whiteScore));
  const whiteShare = 50 + clamped / 40;
  document.querySelector("#eval-fill").style.height = `${whiteShare}%`;
  document.querySelector("#eval-label").textContent = scoreText(whiteScore, mode);
  document.querySelector("#eval-number").textContent = scoreText(score, mode);
  document.querySelector("#eval-description").textContent = evalDescription(score, mode);
}

async function refreshEvaluation() {
  if (state.model === "classical") {
    updateEvaluation(staticEvaluation());
    return;
  }
  if (!(state.model === "v2" ? state.modelReady : state.strongModelReady) || game.isGameOver()) return;
  const position = game.fen();
  const mode = state.model;
  try {
    const score = await requestEngine("evaluate", position);
    if (game.fen() === position && state.model === mode) updateEvaluation(score, mode);
  } catch (error) {
    document.querySelector("#game-status").textContent = `Evaluation error: ${error.message}`;
  }
}

function render() {
  renderBoard();
  renderHistory();
  renderTurn();
  document.querySelector("#opponent-model").textContent = getModelLabel();
  document.querySelector("#undo-move").disabled = state.busy || game.history().length === 0;
  modelSelect.disabled = state.busy;
  document.querySelector("#flip-board").disabled = state.busy;
  document.querySelectorAll(".side-choice").forEach((choice) => { choice.disabled = state.busy; });
  analyzeButton.disabled = state.busy || (state.model === "v2" && !state.modelReady)
    || ((state.model === "neural" || state.model === "hybrid") && !state.strongModelReady);
  if (game.isGameOver()) analyzeButton.disabled = true;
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

function makePlayerMove(from, to) {
  if (state.busy || game.isGameOver() || game.turn() !== state.player) return;
  try {
    const specification = { from, to };
    const promotion = maybePromote(from, to);
    if (promotion) specification.promotion = promotion;
    const move = game.move(specification);
    state.lastMove = [move.from, move.to];
    state.selected = null;
    state.targets = [];
    state.hint = null;
    if (game.isGameOver()) refreshEvaluation();
    render();
    if (!game.isGameOver()) window.setTimeout(playEngineMove, 80);
  } catch {
    setSelection(to);
  }
}

async function playEngineMove() {
  if (state.busy || game.isGameOver() || game.turn() === state.player) return;
  if ((state.model === "v2" && !state.modelReady)
    || ((state.model === "neural" || state.model === "hybrid") && !state.strongModelReady)) return;
  state.busy = true;
  render();
  try {
    await new Promise((resolve) => window.setTimeout(resolve, 50));
    const result = await requestEngine("search");
    if (!result?.move) return;
    const specification = { from: result.move.from, to: result.move.to };
    if (result.move.promotion) specification.promotion = result.move.promotion;
    const move = game.move(specification);
    state.lastMove = [move.from, move.to];
    state.hint = null;
    updateEvaluation(-result.score, state.model);
    document.querySelector("#best-move").textContent = move.san;
    document.querySelector("#best-move-detail").textContent =
      `Deffish played · ${scoreText(result.score, state.model)} · ${result.nodes.toLocaleString()} nodes at depth ${result.depth}`;
  } catch (error) {
    document.querySelector("#game-status").textContent = `Engine error: ${error.message}`;
  } finally {
    state.busy = false;
    render();
  }
}

async function analyze() {
  if (state.busy || game.isGameOver()) return;
  state.busy = true;
  analyzeButton.textContent = "Analyzing position…";
  render();
  try {
    const result = await requestEngine("search");
    if (!result) {
      document.querySelector("#best-move").textContent = "—";
      document.querySelector("#best-move-detail").textContent = "No legal moves";
      updateEvaluation(0);
    } else {
      const san = game.moves({ verbose: true }).find((move) => move.from === result.move.from && move.to === result.move.to)?.san || result.move.san;
      state.hint = [result.move.from, result.move.to];
      document.querySelector("#best-move").textContent = san;
      document.querySelector("#best-move-detail").textContent =
        `${scoreText(result.score, state.model)} · ${result.nodes.toLocaleString()} nodes at depth ${result.depth}`;
      updateEvaluation(result.score, state.model);
    }
  } catch (error) {
    document.querySelector("#best-move").textContent = "Unavailable";
    document.querySelector("#best-move-detail").textContent = error.message;
  } finally {
    state.busy = false;
    analyzeButton.innerHTML = "<span>✦</span> Predict best move";
    render();
  }
}

boardElement.addEventListener("click", (event) => {
  const square = event.target.closest("[data-square]")?.dataset.square;
  if (!square || state.busy || game.turn() !== state.player) return;
  if (state.selected && state.targets.includes(square)) makePlayerMove(state.selected, square);
  else setSelection(square);
});
boardElement.addEventListener("dragstart", (event) => {
  const from = event.target.dataset.from;
  if (!from || state.busy || game.turn() !== state.player) {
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

document.querySelector("#new-game").addEventListener("click", () => {
  game.reset();
  state.selected = null;
  state.targets = [];
  state.lastMove = null;
  state.hint = null;
  updateEvaluation(0);
  document.querySelector("#best-move").textContent = "—";
  document.querySelector("#best-move-detail").textContent = "Ask Deffish to analyze the position";
  render();
  if (state.player === "b") window.setTimeout(playEngineMove, 80);
});
document.querySelector("#load-position").addEventListener("click", () => {
  if (state.busy) return;
  try {
    const position = new Chess(fenInput.value.trim());
    game.load(position.fen());
    state.selected = null;
    state.targets = [];
    state.lastMove = null;
    state.hint = null;
    document.querySelector("#best-move").textContent = "—";
    document.querySelector("#best-move-detail").textContent = "Ask Deffish to analyze the position";
    if (game.turn() === state.player) refreshEvaluation();
    fenMessage.textContent = `Position loaded. ${game.turn() === "w" ? "White" : "Black"} to move.`;
    render();
    if (!game.isGameOver() && game.turn() !== state.player) window.setTimeout(playEngineMove, 80);
  } catch (error) {
    fenMessage.textContent = `Invalid FEN: ${error.message}`;
  }
});
document.querySelector("#undo-move").addEventListener("click", () => {
  if (state.busy || !game.history().length) return;
  game.undo();
  if (game.turn() !== state.player && game.history().length) game.undo();
  state.selected = null;
  state.targets = [];
  state.lastMove = null;
  state.hint = null;
  if (game.turn() === state.player) refreshEvaluation();
  document.querySelector("#best-move").textContent = "—";
  document.querySelector("#best-move-detail").textContent = "Ask Deffish to analyze the position";
  render();
  if (state.player === "b" && game.turn() !== state.player) window.setTimeout(playEngineMove, 80);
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
    state.lastMove = null;
    state.hint = null;
    state.selected = null;
    state.targets = [];
    document.querySelector("#best-move").textContent = "—";
    document.querySelector("#best-move-detail").textContent = "Ask Deffish to analyze the position";
    updateEvaluation(0);
    render();
    if (state.player === "b") window.setTimeout(playEngineMove, 80);
  });
});
modelSelect.addEventListener("change", async () => {
  state.model = modelSelect.value;
  document.querySelector("#opponent-model").textContent = getModelLabel();
  if ((state.model === "neural" || state.model === "hybrid") && !state.strongModelReady) {
    state.busy = true;
    document.querySelector(".field-hint").textContent = "Loading StrongChessNet locally…";
    render();
    try {
      await requestEngine("load-strong");
      state.strongModelReady = true;
      document.querySelector(".field-hint").textContent = "StrongChessNet loaded locally.";
    } catch (error) {
      state.model = "classical";
      modelSelect.value = "classical";
      document.querySelector(".field-hint").textContent = `StrongChessNet unavailable: ${error.message}`;
    } finally {
      state.busy = false;
    }
  }
  if (game.turn() === state.player) refreshEvaluation();
  document.querySelector("#best-move").textContent = "—";
  document.querySelector("#best-move-detail").textContent = "Model changed. Analyze this position.";
  render();
  if (!game.isGameOver() && game.turn() !== state.player) window.setTimeout(playEngineMove, 80);
});
depthSelect.addEventListener("change", () => {
  document.querySelector("#depth-note").textContent = ({ 2: "QUICK", 3: "BALANCED", 4: "SLOWER" })[depthSelect.value];
});
analyzeButton.addEventListener("click", analyze);

updateEvaluation(0);
render();
