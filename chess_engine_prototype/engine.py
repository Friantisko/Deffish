"""A small, readable chess engine prototype.

This is a learning project, not a tournament-strength engine. It uses
python-chess for legal move generation and implements its own evaluation,
negamax alpha-beta search, quiescence search, and controlled move randomization.
"""

from __future__ import annotations

import math
import random
from dataclasses import dataclass
from typing import Callable, Optional

import chess

# Scores are in centipawns (100 = roughly one pawn).
PIECE_VALUES = {
    chess.PAWN: 100,
    chess.KNIGHT: 320,
    chess.BISHOP: 335,
    chess.ROOK: 500,
    chess.QUEEN: 900,
    chess.KING: 20_000,
}

MATE_SCORE = 100_000
INF = 1_000_000
MAX_QUIESCENCE_PLY = 6


@dataclass
class MoveChoice:
    move: Optional[chess.Move]
    best_score_cp: Optional[int]
    nodes: int
    candidates: int


def evaluate(board: chess.Board) -> int:
    """Return a static score from the side-to-move perspective."""
    white_score = 0

    for square, piece in board.piece_map().items():
        file_index = chess.square_file(square)
        rank_index = chess.square_rank(square)
        value = PIECE_VALUES[piece.piece_type]

        if piece.piece_type == chess.PAWN:
            # Reward pawns for advancing and occupying the central files.
            progress = rank_index if piece.color == chess.WHITE else 7 - rank_index
            value += progress * 7
            if 2 <= file_index <= 5:
                value += 4

        elif piece.piece_type == chess.KNIGHT:
            # Knights tend to be more useful toward the centre.
            centre = (3.5 - abs(file_index - 3.5)) + (3.5 - abs(rank_index - 3.5))
            value += int(centre * 8)

        elif piece.piece_type == chess.BISHOP:
            centre = (3.5 - abs(file_index - 3.5)) + (3.5 - abs(rank_index - 3.5))
            value += int(centre * 4)

        elif piece.piece_type == chess.ROOK:
            # Small bonus for a rook on the seventh rank.
            if piece.color == chess.WHITE and rank_index == 6:
                value += 12
            elif piece.color == chess.BLACK and rank_index == 1:
                value += 12

        if piece.color == chess.WHITE:
            white_score += value
        else:
            white_score -= value

    # Negamax requires the score to be from the side-to-move perspective.
    return white_score if board.turn == chess.WHITE else -white_score


def is_draw_position(board: chess.Board) -> bool:
    """Recognise common drawn positions during search."""
    return (
        board.is_stalemate()
        or board.is_insufficient_material()
        or board.halfmove_clock >= 100
        or board.is_repetition(3)
    )


def move_order_score(board: chess.Board, move: chess.Move) -> int:
    """Put promising moves first to make alpha-beta pruning more effective."""
    score = 0

    if board.is_capture(move):
        victim = board.piece_at(move.to_square)
        if victim is None and board.is_en_passant(move):
            victim_value = PIECE_VALUES[chess.PAWN]
        else:
            victim_value = PIECE_VALUES[victim.piece_type] if victim else 0

        attacker = board.piece_at(move.from_square)
        attacker_value = PIECE_VALUES[attacker.piece_type] if attacker else 0
        score += 10_000 + 10 * victim_value - attacker_value

    if move.promotion:
        score += 8_000 + PIECE_VALUES[move.promotion]

    return score


class Searcher:
    def __init__(self, evaluator: Optional[Callable[[chess.Board], int]] = None) -> None:
        self.nodes = 0
        self.evaluator = evaluator if evaluator is not None else evaluate

    def ordered_moves(self, board: chess.Board) -> list[chess.Move]:
        moves = list(board.legal_moves)
        moves.sort(key=lambda m: move_order_score(board, m), reverse=True)
        return moves

    def quiescence(
        self,
        board: chess.Board,
        alpha: int,
        beta: int,
        ply: int,
        qply: int,
    ) -> int:
        """Search captures/promotions past the normal depth limit."""
        self.nodes += 1

        if board.is_checkmate():
            return -MATE_SCORE + ply
        if is_draw_position(board):
            return 0

        in_check = board.is_check()
        stand_pat = self.evaluator(board)

        if not in_check:
            if stand_pat >= beta:
                return stand_pat
            alpha = max(alpha, stand_pat)
            if qply >= MAX_QUIESCENCE_PLY:
                return alpha
            moves = [
                move for move in self.ordered_moves(board)
                if board.is_capture(move) or move.promotion
            ]
        else:
            # While in check, the side must consider all legal evasions.
            if qply >= MAX_QUIESCENCE_PLY:
                return stand_pat
            moves = self.ordered_moves(board)

        for move in moves:
            board.push(move)
            score = -self.quiescence(board, -beta, -alpha, ply + 1, qply + 1)
            board.pop()

            if score >= beta:
                return score
            if score > alpha:
                alpha = score

        return alpha

    def negamax(
        self,
        board: chess.Board,
        depth: int,
        alpha: int,
        beta: int,
        ply: int,
    ) -> int:
        self.nodes += 1

        if board.is_checkmate():
            return -MATE_SCORE + ply
        if is_draw_position(board):
            return 0
        if depth <= 0:
            return self.quiescence(board, alpha, beta, ply, 0)

        moves = self.ordered_moves(board)
        if not moves:
            # No legal moves and not checkmate means stalemate.
            return 0

        best_score = -INF
        for move in moves:
            board.push(move)
            score = -self.negamax(board, depth - 1, -beta, -alpha, ply + 1)
            board.pop()

            if score > best_score:
                best_score = score
            if score > alpha:
                alpha = score
            if alpha >= beta:
                break

        return best_score


def choose_move(
    board: chess.Board,
    depth: int = 2,
    temperature_cp: float = 15.0,
    max_loss_cp: int = 35,
    rng: Optional[random.Random] = None,
    evaluator: Optional[Callable[[chess.Board], int]] = None,
) -> MoveChoice:
    """Choose a strong move, with optional controlled randomness.

    Only moves within max_loss_cp of the best searched move are eligible.
    A softmax-style weighting favours the best move but sometimes selects a
    close alternative. Set temperature_cp to 0 for deterministic best-move play.
    """
    if depth < 1:
        raise ValueError("depth must be at least 1")
    if temperature_cp < 0:
        raise ValueError("temperature_cp cannot be negative")
    if max_loss_cp < 0:
        raise ValueError("max_loss_cp cannot be negative")

    legal_moves = list(board.legal_moves)
    if not legal_moves:
        return MoveChoice(None, None, 0, 0)

    if rng is None:
        rng = random.Random()

    searcher = Searcher(evaluator=evaluator)
    scored_moves: list[tuple[chess.Move, int]] = []

    # Give every root move a full window so the returned scores are comparable.
    for move in searcher.ordered_moves(board):
        board.push(move)
        score = -searcher.negamax(board, depth - 1, -INF, INF, 1)
        board.pop()
        scored_moves.append((move, score))

    best_score = max(score for _, score in scored_moves)
    candidates = [
        (move, score)
        for move, score in scored_moves
        if score >= best_score - max_loss_cp
    ]

    if temperature_cp == 0 or len(candidates) == 1:
        chosen_move = max(candidates, key=lambda item: item[1])[0]
    else:
        # Scores are relative to the best score, so weights stay <= 1.
        weights = [
            math.exp((score - best_score) / temperature_cp)
            for _, score in candidates
        ]
        chosen_move = rng.choices(
            [move for move, _ in candidates], weights=weights, k=1
        )[0]

    return MoveChoice(
        move=chosen_move,
        best_score_cp=best_score,
        nodes=searcher.nodes,
        candidates=len(candidates),
    )
