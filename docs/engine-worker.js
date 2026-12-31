import { Chess } from "https://cdn.jsdelivr.net/npm/chess.js@1.4.0/+esm";
import * as ort from "https://cdn.jsdelivr.net/npm/onnxruntime-web@1.20.1/dist/ort.min.mjs";

const PIECE_VALUES = { p: 100, n: 320, b: 330, r: 500, q: 900, k: 0 };
const MATE = 100000;
const MAX_QUIESCENCE_PLY = 3;
const NEURAL_SHORTLIST_SIZE = 4;
const ONNX_CACHE_LIMIT = 50000;
let model = null;
let weights = null;
const neuralCache = new Map();
const onnxEvalCache = new Map();
let onnxSession = null;
let onnxSessionPromise = null;
let strongModelPromise = null;

function tensor(name) {
  const item = model.tensors[name];
  return weights.subarray(item.offset, item.offset + item.length);
}

function makeBatchNorm(name) {
  const scale = tensor(`${name}.weight`);
  const bias = tensor(`${name}.bias`);
  const mean = tensor(`${name}.running_mean`);
  const variance = tensor(`${name}.running_var`);
  const fusedScale = new Float32Array(scale.length);
  const fusedBias = new Float32Array(scale.length);
  for (let i = 0; i < scale.length; i += 1) {
    fusedScale[i] = scale[i] / Math.sqrt(variance[i] + model.batchNormEpsilon);
    fusedBias[i] = bias[i] - mean[i] * fusedScale[i];
  }
  return { scale: fusedScale, bias: fusedBias };
}

function conv(input, inChannels, outChannels, kernelSize, kernel, norm, activate) {
  const output = new Float32Array(outChannels * 64);
  const radius = Math.floor(kernelSize / 2);
  const kernelArea = kernelSize * kernelSize;
  for (let outChannel = 0; outChannel < outChannels; outChannel += 1) {
    const weightsOffset = outChannel * inChannels * kernelArea;
    const outputOffset = outChannel * 64;
    for (let row = 0; row < 8; row += 1) {
      for (let col = 0; col < 8; col += 1) {
        let sum = 0;
        for (let inChannel = 0; inChannel < inChannels; inChannel += 1) {
          const inputOffset = inChannel * 64;
          const kernelOffset = weightsOffset + inChannel * kernelArea;
          for (let ky = 0; ky < kernelSize; ky += 1) {
            const inputRow = row + ky - radius;
            if (inputRow < 0 || inputRow > 7) continue;
            for (let kx = 0; kx < kernelSize; kx += 1) {
              const inputCol = col + kx - radius;
              if (inputCol < 0 || inputCol > 7) continue;
              sum += input[inputOffset + inputRow * 8 + inputCol]
                * kernel[kernelOffset + ky * kernelSize + kx];
            }
          }
        }
        const value = sum * norm.scale[outChannel] + norm.bias[outChannel];
        output[outputOffset + row * 8 + col] = activate ? Math.max(0, value) : value;
      }
    }
  }
  return output;
}

function linear(input, name, outputSize) {
  const kernel = tensor(`${name}.weight`);
  const bias = tensor(`${name}.bias`);
  const output = new Float32Array(outputSize);
  for (let out = 0; out < outputSize; out += 1) {
    let sum = bias[out];
    const offset = out * input.length;
    for (let i = 0; i < input.length; i += 1) sum += input[i] * kernel[offset + i];
    output[out] = sum;
  }
  return output;
}

function encode(board) {
  const planes = new Float32Array(17 * 64);
  const rows = board.board();
  for (let row = 0; row < 8; row += 1) {
    for (let col = 0; col < 8; col += 1) {
      const piece = rows[row][col];
      if (!piece) continue;
      const pieceIndex = "pnbrqk".indexOf(piece.type);
      const plane = (piece.color === "w" ? 0 : 6) + pieceIndex;
      planes[plane * 64 + (7 - row) * 8 + col] = 1;
    }
  }
  const fen = board.fen().split(" ");
  planes.fill(board.turn() === "w" ? 1 : 0, 12 * 64, 13 * 64);
  const castling = fen[2];
  for (const [channel, right] of [[13, "K"], [14, "Q"], [15, "k"], [16, "q"]]) {
    if (castling.includes(right)) planes.fill(1, channel * 64, (channel + 1) * 64);
  }
  return planes;
}

function strongNetworkEvaluation(board) {
  const cacheKey = board.fen().split(" ").slice(0, 4).join(" ");
  const cached = neuralCache.get(cacheKey);
  if (cached !== undefined) return cached;
  let output = conv(
    encode(board), 17, 128, 3, tensor("stem.0.weight"), makeBatchNorm("stem.1"), true,
  );
  for (let block = 0; block < 6; block += 1) {
    const prefix = `blocks.${block}`;
    const first = conv(
      output, 128, 128, 3, tensor(`${prefix}.conv1.weight`), makeBatchNorm(`${prefix}.bn1`), true,
    );
    const second = conv(
      first, 128, 128, 3, tensor(`${prefix}.conv2.weight`), makeBatchNorm(`${prefix}.bn2`), false,
    );
    for (let i = 0; i < output.length; i += 1) output[i] = Math.max(0, output[i] + second[i]);
  }
  output = conv(
    output, 128, 32, 1, tensor("head.0.weight"), makeBatchNorm("head.1"), true,
  );
  const hidden = linear(output, "head.4", 256);
  for (let i = 0; i < hidden.length; i += 1) hidden[i] = Math.max(0, hidden[i]);
  const prediction = Math.tanh(linear(hidden, "head.7", 1)[0]);
  const clipped = Math.max(-0.995, Math.min(0.995, prediction));
  const score = 400 * Math.atanh(clipped);
  neuralCache.set(cacheKey, score);
  if (neuralCache.size > 4096) neuralCache.delete(neuralCache.keys().next().value);
  return score;
}

function materialEvaluation(board) {
  let whiteScore = 0;
  const rows = board.board();
  for (let row = 0; row < 8; row += 1) {
    for (let col = 0; col < 8; col += 1) {
      const piece = rows[row][col];
      if (piece) whiteScore += piece.color === "w" ? PIECE_VALUES[piece.type] : -PIECE_VALUES[piece.type];
    }
  }
  return board.turn() === "w" ? whiteScore : -whiteScore;
}

function classicalEvaluation(board) {
  let whiteScore = 0;
  const rows = board.board();
  for (let row = 0; row < 8; row += 1) {
    for (let col = 0; col < 8; col += 1) {
      const piece = rows[row][col];
      if (!piece) continue;
      let value = piece.type === "b" ? 335 : PIECE_VALUES[piece.type];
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
  return board.turn() === "w" ? whiteScore : -whiteScore;
}

function evaluate(board, mode) {
  if (mode === "classical") return classicalEvaluation(board);
  const neural = strongNetworkEvaluation(board);
  if (mode === "neural") return neural;
  return Math.round(neural * 0.8 + materialEvaluation(board) * 0.2);
}

function terminalScore(board, ply) {
  if (board.isCheckmate()) return -MATE + ply;
  return board.isGameOver() ? 0 : null;
}

function orderScore(board, move) {
  let score = 0;
  if (move.isCapture()) {
    const victim = board.get(move.to);
    const victimValue = victim ? PIECE_VALUES[victim.type] : PIECE_VALUES.p;
    const attacker = board.get(move.from);
    score += 10000 + 10 * victimValue - (attacker ? PIECE_VALUES[attacker.type] : 0);
  }
  if (move.promotion) score += 8000 + PIECE_VALUES[move.promotion];
  return score;
}

function orderedMoves(board, moves = board.moves({ verbose: true })) {
  return moves.sort((a, b) => orderScore(board, b) - orderScore(board, a));
}

function playMove(board, move) {
  const specification = { from: move.from, to: move.to };
  if (move.promotion) specification.promotion = move.promotion;
  return board.move(specification);
}

function quiescence(board, alpha, beta, ply, qply, mode, counter) {
  counter.nodes += 1;
  const terminal = terminalScore(board, ply);
  if (terminal !== null) return terminal;
  const inCheck = board.isCheck();
  const standPat = evaluate(board, mode);
  if (!inCheck) {
    if (standPat >= beta) return standPat;
    alpha = Math.max(alpha, standPat);
    if (qply >= MAX_QUIESCENCE_PLY) return alpha;
  } else if (qply >= MAX_QUIESCENCE_PLY) {
    return standPat;
  }
  const moves = orderedMoves(board).filter((move) => inCheck || move.isCapture() || move.promotion);
  for (const move of moves) {
    playMove(board, move);
    const score = -quiescence(board, -beta, -alpha, ply + 1, qply + 1, mode, counter);
    board.undo();
    if (score >= beta) return score;
    alpha = Math.max(alpha, score);
  }
  return alpha;
}

function negamax(board, depth, alpha, beta, ply, mode, counter) {
  counter.nodes += 1;
  const terminal = terminalScore(board, ply);
  if (terminal !== null) return terminal;
  if (depth <= 0) return quiescence(board, alpha, beta, ply, 0, mode, counter);
  let best = -Infinity;
  for (const move of orderedMoves(board)) {
    playMove(board, move);
    const score = -negamax(board, depth - 1, -beta, -alpha, ply + 1, mode, counter);
    board.undo();
    best = Math.max(best, score);
    alpha = Math.max(alpha, score);
    if (alpha >= beta) break;
  }
  return best;
}

function search(fen, mode, depth) {
  const board = new Chess(fen);
  const moves = orderedMoves(board);
  if (!moves.length) return null;
  const counter = { nodes: 0 };
  const candidates = [];
  for (const move of moves) {
    playMove(board, move);
    const score = -negamax(board, depth - 1, -Infinity, Infinity, 1, "classical", counter);
    board.undo();
    candidates.push({ move, searchScore: score });
  }
  if (mode === "classical") {
    candidates.sort((a, b) => b.searchScore - a.searchScore);
    return { move: candidates[0].move, score: candidates[0].searchScore, nodes: counter.nodes, depth };
  }

  candidates.sort((a, b) => b.searchScore - a.searchScore);
  const shortlist = candidates.slice(0, NEURAL_SHORTLIST_SIZE);
  for (const candidate of shortlist) {
    playMove(board, candidate.move);
    const terminal = terminalScore(board, 1);
    const neural = terminal === null ? -strongNetworkEvaluation(board) : -terminal;
    const material = terminal === null ? -materialEvaluation(board) : -terminal;
    candidate.score = mode === "neural" ? neural : Math.round(neural * 0.8 + material * 0.2);
    board.undo();
  }
  shortlist.sort((a, b) => b.score - a.score);
  return { move: shortlist[0].move, score: shortlist[0].score, nodes: counter.nodes, depth };
}

async function loadStrongModel() {
  if (model) return;
  if (strongModelPromise) return strongModelPromise;
  strongModelPromise = (async () => {
    const metadataResponse = await fetch("./model.json");
    if (!metadataResponse.ok) throw new Error(`Model metadata returned ${metadataResponse.status}`);
    model = await metadataResponse.json();
    if (model.architecture !== "StrongChessNet-v1" || model.inputChannels !== 17 || model.blocks !== 6) {
      throw new Error("Unsupported browser model format.");
    }
    const weightResponse = await fetch("./model.bin");
    if (!weightResponse.ok) throw new Error(`Model weights returned ${weightResponse.status}`);
    const buffer = await weightResponse.arrayBuffer();
    weights = new Float32Array(buffer);
    for (const [name, entry] of Object.entries(model.tensors)) {
      if (entry.offset + entry.length > weights.length) throw new Error(`Invalid model tensor: ${name}`);
    }
    strongNetworkEvaluation(new Chess());
  })();
  try {
    await strongModelPromise;
  } catch (error) {
    model = null;
    weights = null;
    strongModelPromise = null;
    throw error;
  }
}

async function loadOnnxModel() {
  if (onnxSession) return;
  if (onnxSessionPromise) return onnxSessionPromise;
  onnxSessionPromise = (async () => {
    ort.env.wasm.wasmPaths = "https://cdn.jsdelivr.net/npm/onnxruntime-web@1.20.1/dist/";
    ort.env.wasm.numThreads = 1;
    const path = new URL("./models/chess_v2.onnx", import.meta.url).href;
    const session = await ort.InferenceSession.create(path, {
      executionProviders: ["wasm"],
      graphOptimizationLevel: "all",
    });
    if (!session.inputNames.includes("board") || !session.outputNames.includes("eval")) {
      throw new Error("The ONNX model must accept 'board' and return 'eval'.");
    }
    onnxSession = session;
    await evaluateOnnxWhite(new Chess());
    onnxEvalCache.clear();
  })();
  try {
    await onnxSessionPromise;
  } catch (error) {
    onnxSession = null;
    onnxSessionPromise = null;
    throw error;
  }
}

function encodeOnnxInput(board) {
  const data = new Float32Array(17 * 64);
  const matrix = board.board();
  for (let row = 0; row < 8; row += 1) {
    for (let col = 0; col < 8; col += 1) {
      const piece = matrix[row][col];
      if (!piece) continue;
      const channel = (piece.color === "w" ? 0 : 6) + "pnbrqk".indexOf(piece.type);
      data[channel * 64 + (7 - row) * 8 + col] = 1;
    }
  }
  if (board.turn() === "w") data.fill(1, 12 * 64, 13 * 64);
  const castling = board.fen().split(" ")[2];
  for (const [channel, right] of [[13, "K"], [14, "Q"], [15, "k"], [16, "q"]]) {
    if (castling.includes(right)) data.fill(1, channel * 64, (channel + 1) * 64);
  }
  return data;
}

function materialWhite(board) {
  let score = 0;
  for (const row of board.board()) {
    for (const piece of row) {
      if (!piece) continue;
      score += (piece.color === "w" ? 1 : -1) * PIECE_VALUES[piece.type];
    }
  }
  return score;
}

async function evaluateOnnxWhite(board) {
  const key = board.fen();
  const cached = onnxEvalCache.get(key);
  if (cached !== undefined) return cached;
  if (!onnxSession) throw new Error("Chess Engine V2 ONNX model is not loaded.");
  const input = new ort.Tensor("float32", encodeOnnxInput(board), [1, 17, 8, 8]);
  const outputs = await onnxSession.run({ board: input });
  const raw = outputs.eval?.data?.[0];
  if (!Number.isFinite(raw)) throw new Error("ONNX model returned an invalid evaluation.");
  const clipped = Math.max(-0.995, Math.min(0.995, raw));
  const neural = Math.atanh(clipped) * 400;
  const score = Math.round(neural * 0.75 + materialWhite(board) * 0.25);
  if (onnxEvalCache.size >= ONNX_CACHE_LIMIT) onnxEvalCache.clear();
  onnxEvalCache.set(key, score);
  return score;
}

async function searchOnnx(fen, depth) {
  const board = new Chess(fen);
  const maximizing = board.turn() === "w";
  const moves = orderedMoves(board);
  if (!moves.length) return null;
  const searchCounter = { nodes: 0 };
  const candidates = [];
  for (const move of moves) {
    playMove(board, move);
    const score = -negamax(board, depth - 1, -Infinity, Infinity, 1, "classical", searchCounter);
    board.undo();
    candidates.push({ move, searchScore: score });
  }

  candidates.sort((a, b) => b.searchScore - a.searchScore);
  const shortlist = candidates.slice(0, NEURAL_SHORTLIST_SIZE);
  for (const candidate of shortlist) {
    playMove(board, candidate.move);
    const terminal = terminalScore(board, 1);
    const whiteScore = terminal === null ? await evaluateOnnxWhite(board) : -terminal;
    candidate.score = maximizing ? whiteScore : -whiteScore;
    board.undo();
  }
  shortlist.sort((a, b) => b.score - a.score);
  const best = shortlist[0];
  return {
    move: best.move,
    score: best.score,
    nodes: searchCounter.nodes + shortlist.length,
    depth,
  };
}

self.addEventListener("message", async (event) => {
  const { id, action, fen, mode, depth } = event.data;
  try {
    if (action === "load-strong") {
      await loadStrongModel();
      self.postMessage({ id, result: true });
      return;
    }
    if (action === "search") {
      if (mode === "v2") {
        await loadOnnxModel();
        self.postMessage({ id, result: await searchOnnx(fen, depth) });
      } else {
        if (mode !== "classical") await loadStrongModel();
        self.postMessage({ id, result: search(fen, mode, depth) });
      }
    } else if (action === "evaluate") {
      if (mode === "v2") {
        await loadOnnxModel();
        const board = new Chess(fen);
        const whiteScore = await evaluateOnnxWhite(board);
        self.postMessage({ id, result: board.turn() === "w" ? whiteScore : -whiteScore });
      } else {
        if (mode !== "classical") await loadStrongModel();
        self.postMessage({ id, result: evaluate(new Chess(fen), mode) });
      }
    }
  } catch (error) {
    self.postMessage({ id, error: error instanceof Error ? error.message : String(error) });
  }
});

loadOnnxModel()
  .then(() => self.postMessage({ type: "ready" }))
  .catch((error) => self.postMessage({ type: "load-error", error: error.message }));
