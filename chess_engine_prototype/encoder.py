"""Convert a chess position into 18 side-to-move-relative feature planes."""
from __future__ import annotations

import numpy as np
import chess

ENCODER_VERSION = 1
INPUT_CHANNELS = 18


def encode_board(board: chess.Board) -> np.ndarray:
    """Return float32 features with shape (18, 8, 8).

    Channels 0..5: our P/N/B/R/Q/K.
    Channels 6..11: opponent P/N/B/R/Q/K.
    Channels 12..15: our K-side/Q-side and opponent K-side/Q-side rights.
    Channel 16: en-passant target square.
    Channel 17: halfmove clock, clipped to 100 and broadcast over the board.

    The board is rank-flipped when Black is to move, so the side to move
    always attacks toward the top of the tensor in the same orientation.
    Files are not flipped.
    """
    x = np.zeros((INPUT_CHANNELS, 8, 8), dtype=np.float32)
    us = board.turn

    for square, piece in board.piece_map().items():
        rank = chess.square_rank(square)
        file_ = chess.square_file(square)
        row = 7 - rank if us == chess.WHITE else rank
        side_offset = 0 if piece.color == us else 6
        channel = side_offset + piece.piece_type - 1
        x[channel, row, file_] = 1.0

    def fill_right(channel: int, enabled: bool) -> None:
        if enabled:
            x[channel, :, :] = 1.0

    fill_right(12, board.has_kingside_castling_rights(us))
    fill_right(13, board.has_queenside_castling_rights(us))
    fill_right(14, board.has_kingside_castling_rights(not us))
    fill_right(15, board.has_queenside_castling_rights(not us))

    if board.ep_square is not None:
        rank = chess.square_rank(board.ep_square)
        file_ = chess.square_file(board.ep_square)
        row = 7 - rank if us == chess.WHITE else rank
        x[16, row, file_] = 1.0

    x[17, :, :] = min(board.halfmove_clock, 100) / 100.0
    return x


def encode_fen(fen: str) -> np.ndarray:
    """Parse and encode a FEN, rejecting invalid positions."""
    try:
        board = chess.Board(fen)
    except (ValueError, TypeError) as exc:
        raise ValueError(f"Invalid FEN: {exc}") from exc
    if not board.is_valid():
        raise ValueError("FEN describes an invalid chess position.")
    return encode_board(board)
