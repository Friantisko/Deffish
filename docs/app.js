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
  model: "classical",
  modelData: null,
  busy: false,
};

const modelSelect = document.querySelector("#model-select");
const depthSelect = document.querySelector("#depth-select");
const analyzeButton = document.querySelector("#analyze");
const fenInput = document.querySelector("#fen-input");
const fenMessage = document.querySelector("#fen-message");

function getModelLabel(mode = state.model) {
  return ({ classical: "Classical model", neural: "Neural model", hybrid: "Hybrid model" })[mode];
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

function staticEvaluation(mode = state.model) {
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
  if (mode === "neural" || mode === "hybrid") {
    if (!state.modelData) throw new Error("The browser neural model is still loading.");
    const neural = Math.round(runNetwork(encodePosition(game), state.modelData) * 800);
    const sideScore = turn === "w" ? whiteScore : -whiteScore;
    return mode === "neural" ? neural : Math.round(sideScore * 0.75 + neural * 0.25);
  }
  return turn === "w" ? whiteScore : -whiteScore;
}

function encodePosition(board) {
  const planes = Array.from({ length: 18 }, () => new Float32Array(64));
  const turn = board.turn();
  const matrix = board.board();
  for (let row = 0; row < 8; row += 1) {
    for (let col = 0; col < 8; col += 1) {
      const piece = matrix[row][col];
      if (!piece) continue;
      const ourPiece = piece.color === turn;
      const orientedRow = turn === "w" ? row : 7 - row;
      const plane = (ourPiece ? 0 : 6) + "pnbrqk".indexOf(piece.type);
      planes[plane][orientedRow * 8 + col] = 1;
    }
  }
  const castling = board.fen().split(" ")[2];
  const usWhite = turn === "w";
  planes[12].fill((usWhite ? castling.includes("K") : castling.includes("k")) ? 1 : 0);
  planes[13].fill((usWhite ? castling.includes("Q") : castling.includes("q")) ? 1 : 0);
  planes[14].fill((usWhite ? castling.includes("k") : castling.includes("K")) ? 1 : 0);
  planes[15].fill((usWhite ? castling.includes("q") : castling.includes("Q")) ? 1 : 0);
  const ep = board.fen().split(" ")[3];
  if (ep !== "-") {
    const col = "abcdefgh".indexOf(ep[0]);
    const rank = Number(ep[1]) - 1;
    const row = turn === "w" ? 7 - rank : rank;
    planes[16][row * 8 + col] = 1;
  }
  planes[17].fill(Math.min(Number(board.fen().split(" ")[4]), 100) / 100);
  return planes;
}

function convNorm(input, layer, activate = true) {
  const { inChannels, outChannels, weight } = layer.conv;
  const output = new Float32Array(outChannels * 64);
  for (let out = 0; out < outChannels; out += 1) {
    const outOffset = out * 64;
    for (let y = 0; y < 8; y += 1) {
      for (let x = 0; x < 8; x += 1) {
        let sum = 0;
        for (let channel = 0; channel < inChannels; channel += 1) {
          const inputOffset = channel * 64;
          const weightOffset = (out * inChannels + channel) * 9;
          for (let ky = -1; ky <= 1; ky += 1) {
            const iy = y + ky;
            if (iy < 0 || iy > 7) continue;
            for (let kx = -1; kx <= 1; kx += 1) {
              const ix = x + kx;
              if (ix >= 0 && ix < 8) sum += input[inputOffset + iy * 8 + ix] * weight[weightOffset + (ky + 1) * 3 + kx + 1];
            }
          }
        }
        output[outOffset + y * 8 + x] = sum;
      }
    }
  }
  const { groups, epsilon, weight: scale, bias } = layer.norm;
  const perGroup = outChannels / groups;
  for (let group = 0; group < groups; group += 1) {
    let mean = 0;
    const start = group * perGroup * 64;
    const end = start + perGroup * 64;
    for (let i = start; i < end; i += 1) mean += output[i];
    mean /= end - start;
    let variance = 0;
    for (let i = start; i < end; i += 1) {
      const delta = output[i] - mean;
      variance += delta * delta;
    }
    const inverseStd = 1 / Math.sqrt(variance / (end - start) + epsilon);
    for (let channel = group * perGroup; channel < (group + 1) * perGroup; channel += 1) {
      const offset = channel * 64;
      for (let i = 0; i < 64; i += 1) {
        const normalized = (output[offset + i] - mean) * inverseStd * scale[channel] + bias[channel];
        output[offset + i] = activate ? Math.max(0, normalized) : normalized;
      }
    }
  }
  return output;
}

function linear(input, layer, outputSize) {
  const result = new Float32Array(outputSize);
  const inputSize = input.length;
  for (let out = 0; out < outputSize; out += 1) {
    let sum = layer.bias[out];
    const offset = out * inputSize;
    for (let i = 0; i < inputSize; i += 1) sum += input[i] * layer.weight[offset + i];
    result[out] = sum;
  }
  return result;
}

function runNetwork(input, model) {
  let output = convNorm(input.flatMap((plane) => Array.from(plane)), model.stem);
  for (const block of model.blocks) {
    const first = convNorm(output, block.first);
    const second = convNorm(first, block.second, false);
    for (let i = 0; i < output.length; i += 1) output[i] = Math.max(0, output[i] + second[i]);
  }
  const pooled = new Float32Array(model.channels);
  for (let channel = 0; channel < model.channels; channel += 1) {
    let sum = 0;
    for (let i = 0; i < 64; i += 1) sum += output[channel * 64 + i];
    pooled[channel] = sum / 64;
  }
  const hidden = linear(pooled, model.hidden, 64);
  for (let i = 0; i < hidden.length; i += 1) hidden[i] = Math.max(0, hidden[i]);
  return Math.tanh(linear(hidden, model.output, 1)[0]);
}

function terminalScore(ply) {
  if (game.isCheckmate()) return -MATE + ply;
  if (game.isDraw()) return 0;
  return null;
}

function playMove(move) {
  const specification = { from: move.from, to: move.to };
  if (move.promotion) specification.promotion = move.promotion;
  return game.move(specification);
}

function negamax(depth, alpha, beta, ply, mode) {
  const terminal = terminalScore(ply);
  if (terminal !== null) return terminal;
  if (depth <= 0) return staticEvaluation(mode);
  const moves = game.moves({ verbose: true });
  let best = -Infinity;
  for (const move of moves) {
    playMove(move);
    const score = -negamax(depth - 1, -beta, -alpha, ply + 1, mode);
    game.undo();
    best = Math.max(best, score);
    alpha = Math.max(alpha, score);
    if (alpha >= beta) break;
  }
  return best;
}

function searchPosition(mode, depth) {
  const moves = game.moves({ verbose: true });
  if (!moves.length) return null;
  const searchDepth = mode === "classical" ? depth : Math.min(depth, 1);
  let best = -Infinity;
  let bestMove = null;
  let alpha = -Infinity;
  for (const move of moves) {
    playMove(move);
    const score = -negamax(searchDepth - 1, -Infinity, -alpha, 1, mode);
    game.undo();
    if (score > best) {
      best = score;
      bestMove = move;
    }
    alpha = Math.max(alpha, score);
  }
  return { move: bestMove, score: best, nodes: moves.length };
}

function scoreText(score, mode) {
  if (Math.abs(score) >= MATE - 1000) {
    const moves = Math.max(1, Math.ceil((MATE - Math.abs(score)) / 2));
    return `${score > 0 ? "Mate" : "Mated"} in ${moves}`;
  }
  if (mode === "neural") return `${score >= 0 ? "+" : ""}${(score / 800).toFixed(2)} model`;
  if (mode === "hybrid") return `${score >= 0 ? "+" : ""}${(score / 100).toFixed(1)} blend`;
  return `${score >= 0 ? "+" : ""}${(score / 100).toFixed(1)}`;
}

function evalDescription(score, mode) {
  if (Math.abs(score) > MATE - 1000) return score > 0 ? "Winning by force" : "Losing by force";
  if (mode === "neural") return score > 90 ? "Model favors side to move" : score < -90 ? "Model favors opponent" : "Model sees an even game";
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

function render() {
  renderBoard();
  renderHistory();
  renderTurn();
  document.querySelector("#opponent-model").textContent = getModelLabel();
  document.querySelector("#undo-move").disabled = state.busy || game.history().length === 0;
  document.querySelector("#flip-board").disabled = state.busy;
  document.querySelectorAll(".side-choice").forEach((choice) => { choice.disabled = state.busy; });
  analyzeButton.disabled = state.busy || (state.model !== "classical" && !state.modelData);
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
    updateEvaluation(staticEvaluation());
    render();
    if (!game.isGameOver()) window.setTimeout(playEngineMove, 80);
  } catch {
    setSelection(to);
  }
}

function playEngineMove() {
  if (state.busy || game.isGameOver() || game.turn() === state.player) return;
  if (game.isGameOver()) return;
  state.busy = true;
  render();
  window.setTimeout(() => {
    try {
      const depth = Number(depthSelect.value);
      const result = searchPosition(state.model, depth);
      if (!result?.move) return;
      const move = playMove(result.move);
      state.lastMove = [move.from, move.to];
      state.hint = null;
      updateEvaluation(-result.score, state.model);
      document.querySelector("#best-move").textContent = move.san;
      const depthNote = state.model === "classical" ? "" : " · neural search capped at 1 ply";
      document.querySelector("#best-move-detail").textContent = `Deffish played · ${scoreText(result.score, state.model)} · ${result.nodes} root moves${depthNote}`;
    } catch (error) {
      document.querySelector("#game-status").textContent = `Engine error: ${error.message}`;
    } finally {
      state.busy = false;
      render();
    }
  }, 50);
}

function analyze() {
  if (state.busy || game.isGameOver()) return;
  state.busy = true;
  analyzeButton.textContent = "Analyzing position…";
  render();
  window.setTimeout(() => {
    try {
      const result = searchPosition(state.model, Number(depthSelect.value));
      if (!result) {
        document.querySelector("#best-move").textContent = "—";
        document.querySelector("#best-move-detail").textContent = "No legal moves";
        updateEvaluation(0);
      } else {
        const san = game.moves({ verbose: true }).find((move) => move.from === result.move.from && move.to === result.move.to)?.san || result.move.san;
        state.hint = [result.move.from, result.move.to];
        document.querySelector("#best-move").textContent = san;
        const depthNote = state.model === "classical" ? "" : " · neural search capped at 1 ply";
        document.querySelector("#best-move-detail").textContent = `${scoreText(result.score, state.model)} · ${result.nodes} root moves${depthNote}`;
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
  }, 50);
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
    updateEvaluation(staticEvaluation());
    fenMessage.textContent = `Position loaded. ${game.turn() === "w" ? "White" : "Black"} to move.`;
    render();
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
  updateEvaluation(staticEvaluation());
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
modelSelect.addEventListener("change", () => {
  state.model = modelSelect.value;
  document.querySelector("#opponent-model").textContent = getModelLabel();
  updateEvaluation(staticEvaluation());
  document.querySelector("#best-move").textContent = "—";
  document.querySelector("#best-move-detail").textContent = "Model changed. Analyze this position.";
  render();
  if (!game.isGameOver() && game.turn() !== state.player) window.setTimeout(playEngineMove, 80);
});
depthSelect.addEventListener("change", () => {
  document.querySelector("#depth-note").textContent = ({ 1: "QUICK", 2: "BALANCED", 3: "THOUGHTFUL" })[depthSelect.value];
});
analyzeButton.addEventListener("click", analyze);

async function loadBrowserModel() {
  const neuralOption = modelSelect.querySelector('[value="neural"]');
  const hybridOption = modelSelect.querySelector('[value="hybrid"]');
  try {
    const response = await fetch("./model.json");
    if (!response.ok) throw new Error(`Model file returned ${response.status}`);
    const data = await response.json();
    if (data.architecture !== "ValueNetwork-v1" || data.encoderVersion !== 1) throw new Error("Unsupported browser model format");
    state.modelData = data;
    neuralOption.disabled = false;
    hybridOption.disabled = false;
    neuralOption.textContent = "Neural · trained value network";
    hybridOption.textContent = "Hybrid · classical + neural";
  } catch (error) {
    neuralOption.textContent = "Neural · unavailable";
    hybridOption.textContent = "Hybrid · unavailable";
    document.querySelector(".field-hint").textContent = `Neural model unavailable: ${error.message}`;
  }
}

updateEvaluation(0);
render();
loadBrowserModel();
