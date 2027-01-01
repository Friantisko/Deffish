import { Chess } from "https://cdn.jsdelivr.net/npm/chess.js@1.4.0/+esm";

const PIECE_VALUES = { p: 100, n: 320, b: 335, r: 500, q: 900, k: 0 };
const MATE = 100000;
const MAX_PLY = 128;
const MAX_QPLY = 10;
const PASSED_PAWN_BONUS = [0, 5, 10, 18, 30, 48, 80, 0];
const TT_SIZE = 1 << 18;
const TT_MASK = TT_SIZE - 1;
const TT_EXACT = 0;
const TT_ALPHA = 1;
const TT_BETA = 2;
const FILES = "abcdefgh";
const PIECE_TYPES = "pnbrqk";
const MOBILITY_DIRECTIONS = {
  n: [[-2, -1], [-2, 1], [-1, -2], [-1, 2], [1, -2], [1, 2], [2, -1], [2, 1]],
  b: [[-1, -1], [-1, 1], [1, -1], [1, 1]],
  r: [[-1, 0], [1, 0], [0, -1], [0, 1]],
  q: [[-1, -1], [-1, 1], [1, -1], [1, 1], [-1, 0], [1, 0], [0, -1], [0, 1]],
};

let activeSearchId = null;
const cancelledSearches = new Set();
const zobrist = createZobrist();
const transpositionTable = new Array(TT_SIZE);
const killers = Array.from({ length: MAX_PLY }, () => [null, null]);
const history = new Int32Array(2 * 64 * 64);
let ttAge = 0;

function createZobrist() {
  let seed = 0x6d2b79f5;
  const next = () => {
    seed = Math.imul(seed ^ (seed >>> 15), seed | 1);
    seed ^= seed + Math.imul(seed ^ (seed >>> 7), seed | 61);
    return (seed ^ (seed >>> 14)) >>> 0;
  };
  const pieces = Array.from({ length: 12 }, () => Array.from({ length: 64 }, next));
  const castling = Array.from({ length: 16 }, next);
  const enPassant = Array.from({ length: 8 }, next);
  const halfmove = Array.from({ length: 101 }, next);
  return { pieces, castling, enPassant, halfmove, side: next() };
}

function positionHash(board) {
  const fields = board.fen().split(" ");
  let low = 0;
  let high = 0;
  let row = 0;
  let col = 0;
  for (const cell of fields[0]) {
    if (cell === "/") {
      row += 1;
      col = 0;
    } else if (cell >= "1" && cell <= "8") {
      col += Number(cell);
    } else {
      const pieceIndex = (cell === cell.toUpperCase() ? 0 : 6) + PIECE_TYPES.indexOf(cell.toLowerCase());
      const square = row * 8 + col;
      low ^= zobrist.pieces[pieceIndex][square];
      high ^= zobrist.pieces[pieceIndex][63 - square];
      col += 1;
    }
  }
  let rights = 0;
  if (fields[2].includes("K")) rights |= 1;
  if (fields[2].includes("Q")) rights |= 2;
  if (fields[2].includes("k")) rights |= 4;
  if (fields[2].includes("q")) rights |= 8;
  low ^= zobrist.castling[rights];
  high ^= zobrist.castling[15 - rights];
  if (fields[3] !== "-") {
    const epFile = FILES.indexOf(fields[3][0]);
    low ^= zobrist.enPassant[epFile];
    high ^= zobrist.enPassant[7 - epFile];
  }
  const halfmove = Math.min(100, Number(fields[4]));
  low ^= zobrist.halfmove[halfmove];
  high ^= zobrist.halfmove[100 - halfmove];
  if (fields[1] === "b") {
    low ^= zobrist.side;
    high ^= zobrist.side >>> 1;
  }
  return high * 0x200000 + (low & 0x1fffff);
}

function makePieceSquareTables() {
  const middle = {};
  const end = {};
  for (const type of PIECE_TYPES) {
    middle[type] = new Int16Array(64);
    end[type] = new Int16Array(64);
    for (let square = 0; square < 64; square += 1) {
      const row = Math.floor(square / 8);
      const col = square % 8;
      const rank = 7 - row;
      const center = 7 - (Math.abs(col * 2 - 7) + Math.abs(row * 2 - 7)) / 2;
      if (type === "p") {
        middle[type][square] = rank * 7 + (col >= 2 && col <= 5 ? 4 : 0);
        end[type][square] = rank * 12 + Math.trunc(center * 2);
      } else if (type === "n") {
        middle[type][square] = Math.trunc(center * 9) - 12;
        end[type][square] = Math.trunc(center * 7) - 8;
      } else if (type === "b") {
        middle[type][square] = Math.trunc(center * 5);
        end[type][square] = Math.trunc(center * 5);
      } else if (type === "r") {
        middle[type][square] = rank === 6 ? 14 : (rank === 5 ? 6 : 0);
        end[type][square] = Math.trunc(center * 2);
      } else if (type === "q") {
        middle[type][square] = Math.trunc(center * 2);
        end[type][square] = Math.trunc(center * 4);
      } else {
        middle[type][square] = -Math.trunc(center * 7) - rank * 2;
        end[type][square] = Math.trunc(center * 8);
      }
    }
  }
  return { middle, end };
}

const PST = makePieceSquareTables();

function squareIndex(square) {
  return (8 - Number(square[1])) * 8 + FILES.indexOf(square[0]);
}

function colorSign(color) {
  return color === "w" ? 1 : -1;
}

function isPassedPawn(rows, row, col, color) {
  const direction = color === "w" ? -1 : 1;
  for (let file = Math.max(0, col - 1); file <= Math.min(7, col + 1); file += 1) {
    for (let rank = row + direction; rank >= 0 && rank < 8; rank += direction) {
      if (rows[rank][file]?.type === "p" && rows[rank][file].color !== color) return false;
    }
  }
  return true;
}

function mobilityForPiece(rows, row, col, piece) {
  const directions = MOBILITY_DIRECTIONS[piece.type];
  if (!directions) return 0;
  let mobility = 0;
  for (const [dr, dc] of directions) {
    let targetRow = row + dr;
    let targetCol = col + dc;
    while (targetRow >= 0 && targetRow < 8 && targetCol >= 0 && targetCol < 8) {
      const target = rows[targetRow][targetCol];
      if (target?.color === piece.color) break;
      mobility += 1;
      if (target || piece.type === "n") break;
      targetRow += dr;
      targetCol += dc;
    }
  }
  return mobility;
}

function kingSafety(rows, color, king, pawnFiles) {
  const sign = colorSign(color);
  const row = Math.floor(king / 8);
  const col = king % 8;
  const forward = color === "w" ? -1 : 1;
  const enemy = color === "w" ? "b" : "w";
  let score = 0;
  for (let file = Math.max(0, col - 1); file <= Math.min(7, col + 1); file += 1) {
    const friendlyPawn = pawnFiles[color][file] > 0;
    const enemyPawn = pawnFiles[enemy][file] > 0;
    const shield = rows[row + forward]?.[file]?.type === "p"
      && rows[row + forward][file].color === color;
    if (shield) score += 9;
    else if (!friendlyPawn) score -= enemyPawn ? 6 : 11;
  }
  return score * sign;
}

function evaluateBoard(board, ply = 0, checkTerminal = true) {
  if (checkTerminal) {
    const terminal = terminalScore(board, ply);
    if (terminal !== null) return terminal;
  }
  const rows = board.board();
  const pawnFiles = { w: new Int8Array(8), b: new Int8Array(8) };
  const bishops = { w: 0, b: 0 };
  const kings = { w: -1, b: -1 };
  let middleScore = 0;
  let endScore = 0;
  let phase = 0;

  for (let row = 0; row < 8; row += 1) {
    for (let col = 0; col < 8; col += 1) {
      const piece = rows[row][col];
      if (!piece) continue;
      const sign = colorSign(piece.color);
      const orientedSquare = piece.color === "w" ? row * 8 + col : (7 - row) * 8 + (7 - col);
      middleScore += sign * (PIECE_VALUES[piece.type] + PST.middle[piece.type][orientedSquare]);
      endScore += sign * (PIECE_VALUES[piece.type] + PST.end[piece.type][orientedSquare]);
      if (piece.type === "p") pawnFiles[piece.color][col] += 1;
      if (piece.type === "b") bishops[piece.color] += 1;
      if (piece.type === "k") kings[piece.color] = row * 8 + col;
      if (piece.type === "n" || piece.type === "b") phase += 1;
      else if (piece.type === "r") phase += 2;
      else if (piece.type === "q") phase += 4;
    }
  }

  let structural = 0;
  for (const color of ["w", "b"]) {
    const sign = colorSign(color);
    for (let col = 0; col < 8; col += 1) {
      const count = pawnFiles[color][col];
      if (count > 1) structural -= sign * (count - 1) * 13;
      if (count && (col === 0 || pawnFiles[color][col - 1] === 0)
        && (col === 7 || pawnFiles[color][col + 1] === 0)) structural -= sign * count * 11;
    }
    if (bishops[color] >= 2) structural += sign * 32;
    if (kings[color] >= 0) structural += kingSafety(rows, color, kings[color], pawnFiles);
  }

  let mobility = 0;
  let rookFiles = 0;
  for (let row = 0; row < 8; row += 1) {
    for (let col = 0; col < 8; col += 1) {
      const piece = rows[row][col];
      if (!piece) continue;
      const sign = colorSign(piece.color);
      if (piece.type === "p" && isPassedPawn(rows, row, col, piece.color)) {
        const advance = piece.color === "w" ? 7 - row : row;
        structural += sign * PASSED_PAWN_BONUS[advance];
      }
      if (piece.type === "n" || piece.type === "b" || piece.type === "r" || piece.type === "q") {
        const weight = piece.type === "n" || piece.type === "b" ? 4 : piece.type === "r" ? 2 : 1;
        mobility += sign * mobilityForPiece(rows, row, col, piece) * weight;
      }
      if (piece.type === "r") {
        const ownPawns = pawnFiles[piece.color][col];
        const enemyPawns = pawnFiles[piece.color === "w" ? "b" : "w"][col];
        if (!ownPawns) rookFiles += sign * (enemyPawns ? 10 : 20);
      }
    }
  }

  const phaseWeight = Math.min(24, phase);
  const whiteScore = Math.trunc((middleScore * phaseWeight + endScore * (24 - phaseWeight)) / 24)
    + structural + mobility + rookFiles;
  return board.turn() === "w" ? whiteScore : -whiteScore;
}

function terminalScore(board, ply) {
  const draw = drawScore(board);
  if (draw !== null) return draw;
  const moves = board.moves();
  if (!moves.length) return board.isCheck() ? -MATE + ply : 0;
  return null;
}

function drawScore(board) {
  if (board.isDrawByFiftyMoves()) {
    if (board.isCheck() && board.moves().length === 0) return null;
    return 0;
  }
  if (board.isInsufficientMaterial() || board.isThreefoldRepetition()) return 0;
  return null;
}

function moveKey(move) {
  return `${move.from}${move.to}${move.promotion || ""}`;
}

function captureValue(board, move) {
  const victim = move.flags.includes("e") ? { type: "p" } : board.get(move.to);
  const attacker = board.get(move.from);
  return (victim ? PIECE_VALUES[victim.type] : 0) * 16 - (attacker ? PIECE_VALUES[attacker.type] : 0);
}

function orderMoves(board, moves, ttMove, ply, color) {
  const killersAtPly = killers[Math.min(ply, MAX_PLY - 1)];
  const colorIndex = color === "w" ? 0 : 1;
  for (const move of moves) {
    const key = moveKey(move);
    if (key === ttMove) move.engineOrderScore = 1_000_000;
    else if (move.isCapture()) move.engineOrderScore = 100_000 + captureValue(board, move);
    else if (move.promotion) move.engineOrderScore = 90_000 + PIECE_VALUES[move.promotion];
    else if (key === killersAtPly[0]) move.engineOrderScore = 80_000;
    else if (key === killersAtPly[1]) move.engineOrderScore = 79_000;
    else move.engineOrderScore = history[colorIndex * 4096 + squareIndex(move.from) * 64 + squareIndex(move.to)];
  }
  return moves.sort((a, b) => b.engineOrderScore - a.engineOrderScore);
}

function playMove(board, move) {
  const specification = { from: move.from, to: move.to };
  if (move.promotion) specification.promotion = move.promotion;
  board.move(specification);
}

function storeTransposition(key, depth, score, bound, move, ply) {
  const index = key & TT_MASK;
  const current = transpositionTable[index];
  if (!current || current.key === key || current.age !== ttAge || depth >= current.depth) {
    let storedScore = score;
    if (score > MATE - MAX_PLY) storedScore += ply;
    else if (score < -MATE + MAX_PLY) storedScore -= ply;
    transpositionTable[index] = {
      key, depth, score: storedScore, bound, move: move ? moveKey(move) : null, age: ttAge,
    };
  }
}

function probeScore(entry, alpha, beta, depth, ply) {
  if (!entry || entry.depth < depth) return null;
  let score = entry.score;
  if (score > MATE - MAX_PLY) score -= ply;
  else if (score < -MATE + MAX_PLY) score += ply;
  if (entry.bound === TT_EXACT) return score;
  if (entry.bound === TT_ALPHA && score <= alpha) return score;
  if (entry.bound === TT_BETA && score >= beta) return score;
  return null;
}

function shouldStop(context) {
  if ((context.nodes & 31) === 0 && Date.now() >= context.deadline) context.stopped = true;
  return context.stopped || cancelledSearches.has(context.id);
}

function quiescence(board, alpha, beta, ply, qply, context) {
  context.nodes += 1;
  if (shouldStop(context)) return 0;
  const draw = drawScore(board);
  if (draw !== null) return draw;
  const inCheck = board.isCheck();
  const moves = board.moves({ verbose: true });
  if (!moves.length) return inCheck ? -MATE + ply : 0;
  if (ply >= MAX_PLY) return evaluateBoard(board, ply, false);
  const standPat = evaluateBoard(board, ply, false);
  if (!inCheck) {
    if (standPat >= beta) return standPat;
    alpha = Math.max(alpha, standPat);
    if (qply >= MAX_QPLY) return alpha;
  }

  const tactical = inCheck ? moves : moves.filter((move) => move.isCapture() || move.promotion);
  for (const move of orderMoves(board, tactical, null, ply, board.turn())) {
    playMove(board, move);
    const score = -quiescence(board, -beta, -alpha, ply + 1, qply + 1, context);
    board.undo();
    if (context.stopped || cancelledSearches.has(context.id)) return 0;
    if (score >= beta) return score;
    alpha = Math.max(alpha, score);
  }
  return alpha;
}

function negamax(board, depth, alpha, beta, ply, context, allowNull = true) {
  context.nodes += 1;
  if (shouldStop(context)) return 0;
  const draw = drawScore(board);
  if (draw !== null) return draw;
  if (depth <= 0 || ply >= MAX_PLY) return quiescence(board, alpha, beta, ply, 0, context);

  const inCheck = board.isCheck();
  if (inCheck) depth += 1;
  const originalAlpha = alpha;
  const key = positionHash(board);
  const entry = transpositionTable[key & TT_MASK];
  const ttMove = entry?.key === key ? entry.move : null;
  const ttScore = entry?.key === key ? probeScore(entry, alpha, beta, depth, ply) : null;
  if (ttScore !== null) return ttScore;

  const moves = board.moves({ verbose: true });
  if (!moves.length) return inCheck ? -MATE + ply : 0;

  if (allowNull && !inCheck && depth >= 3 && ply > 0) {
    const material = board.board().flat().some((piece) => piece?.color === board.turn()
      && (piece.type === "q" || piece.type === "r" || piece.type === "b" || piece.type === "n"));
    if (material) {
      const fields = board.fen().split(" ");
      if (Number(fields[4]) < 99) {
        fields[1] = fields[1] === "w" ? "b" : "w";
        fields[3] = "-";
        fields[4] = String(Number(fields[4]) + 1);
        if (fields[1] === "w") fields[5] = String(Number(fields[5]) + 1);
        const nullBoard = new Chess(fields.join(" "));
        const reduction = depth >= 6 ? 3 : 2;
        const score = -negamax(nullBoard, depth - 1 - reduction, -beta, -beta + 1, ply + 1, context, false);
        if (context.stopped) return 0;
        if (score >= beta) return score;
      }
    }
  }

  orderMoves(board, moves, ttMove, ply, board.turn());
  let bestScore = -Infinity;
  let bestMove = null;
  for (let index = 0; index < moves.length; index += 1) {
    const move = moves[index];
    const quiet = !move.isCapture() && !move.promotion;
    playMove(board, move);
    let score;
    if (depth >= 3 && index >= 4 && quiet && !inCheck) {
      const reduction = index >= 10 && depth >= 6 ? 2 : 1;
      score = -negamax(board, depth - 1 - reduction, -alpha - 1, -alpha, ply + 1, context);
      if (score > alpha) score = -negamax(board, depth - 1, -beta, -alpha, ply + 1, context);
    } else {
      score = -negamax(board, depth - 1, -beta, -alpha, ply + 1, context);
    }
    board.undo();
    if (context.stopped || cancelledSearches.has(context.id)) return 0;
    if (score > bestScore) {
      bestScore = score;
      bestMove = move;
    }
    if (score > alpha) alpha = score;
    if (alpha >= beta) {
      if (quiet && ply < MAX_PLY) {
        const keyMove = moveKey(move);
        if (killers[ply][0] !== keyMove) {
          killers[ply][1] = killers[ply][0];
          killers[ply][0] = keyMove;
        }
        const historyIndex = (board.turn() === "w" ? 0 : 1) * 4096
          + squareIndex(move.from) * 64 + squareIndex(move.to);
        history[historyIndex] = Math.min(30_000, history[historyIndex] + depth * depth);
      }
      break;
    }
  }

  const bound = bestScore <= originalAlpha ? TT_ALPHA : bestScore >= beta ? TT_BETA : TT_EXACT;
  storeTransposition(key, depth, bestScore, bound, bestMove, ply);
  return bestScore;
}

function searchRoot(board, depth, context, previousMove, previousScore) {
  const rootMoves = orderMoves(board, board.moves({ verbose: true }), previousMove, 0, board.turn());
  let alpha = -Infinity;
  let beta = Infinity;
  const window = depth >= 4 ? 35 : Infinity;
  if (Number.isFinite(previousScore)) {
    alpha = previousScore - window;
    beta = previousScore + window;
  }
  const windowAlpha = alpha;
  const windowBeta = beta;

  const searchWindow = () => {
    let bestScore = -Infinity;
    let bestMove = null;
    for (const move of rootMoves) {
      if (shouldStop(context)) break;
      playMove(board, move);
      const score = -negamax(board, depth - 1, -beta, -alpha, 1, context);
      board.undo();
      if (context.stopped || cancelledSearches.has(context.id)) break;
      if (score > bestScore) {
        bestScore = score;
        bestMove = move;
      }
      if (score > alpha) alpha = score;
    }
    return { bestMove, bestScore };
  };

  let result = searchWindow();
  if (!context.stopped && Number.isFinite(previousScore)
    && (result.bestScore <= windowAlpha || result.bestScore >= windowBeta)) {
    alpha = -Infinity;
    beta = Infinity;
    result = searchWindow();
  }
  if (result.bestMove) storeTransposition(positionHash(board), depth, result.bestScore, TT_EXACT, result.bestMove, 0);
  return result;
}

async function iterativeSearch(fen, id, timeMs, maxDepth) {
  const board = new Chess(fen);
  const legalMoves = board.moves({ verbose: true });
  if (!legalMoves.length) return null;
  const started = Date.now();
  const context = { id, deadline: started + timeMs, nodes: 0, stopped: false };
  let bestMove = legalMoves[0];
  let bestScore = evaluateBoard(board);
  let completedDepth = 0;
  ttAge = (ttAge + 1) & 255;
  cancelledSearches.delete(id);

  for (let depth = 1; depth <= maxDepth; depth += 1) {
    const result = searchRoot(board, depth, context, bestMove ? moveKey(bestMove) : null,
      completedDepth ? bestScore : NaN);
    if (context.stopped || cancelledSearches.has(id)) break;
    if (result.bestMove) {
      bestMove = result.bestMove;
      bestScore = result.bestScore;
      completedDepth = depth;
    }
    self.postMessage({
      id,
      type: "progress",
      progress: {
        depth: completedDepth,
        maxDepth,
        nodes: context.nodes,
        score: bestScore,
        bestMove,
        elapsedMs: Date.now() - started,
      },
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    if (Date.now() >= context.deadline || cancelledSearches.has(id)) break;
  }

  cancelledSearches.delete(id);
  return {
    move: bestMove,
    score: bestScore,
    nodes: context.nodes,
    depth: completedDepth,
    elapsedMs: Date.now() - started,
  };
}

self.addEventListener("message", async (event) => {
  const { id, action, fen } = event.data;
  try {
    if (action === "cancel") {
      cancelledSearches.add(event.data.searchId);
      return;
    }
    if (action === "evaluate") {
      const board = new Chess(fen);
      self.postMessage({ id, result: terminalScore(board, 0) ?? evaluateBoard(board) });
      return;
    }
    if (action === "search") {
      if (activeSearchId !== null) cancelledSearches.add(activeSearchId);
      activeSearchId = id;
      const timeMs = Math.max(1000, Math.min(15000, Number(event.data.timeMs) || 5000));
      const maxDepth = Math.max(1, Math.min(12, Math.trunc(Number(event.data.maxDepth) || 12)));
      const result = await iterativeSearch(fen, id, timeMs, maxDepth);
      if (activeSearchId === id) activeSearchId = null;
      self.postMessage({ id, result });
    }
  } catch (error) {
    if (activeSearchId === id) activeSearchId = null;
    self.postMessage({ id, error: error instanceof Error ? error.message : String(error) });
  }
});
