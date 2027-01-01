from __future__ import annotations

import argparse
import random

import chess

from engine import MATE_SCORE, Searcher, choose_move, evaluate


def parse_human_move(board: chess.Board, raw: str) -> chess.Move:
    """Accept SAN (Nf3) or UCI (g1f3) notation."""
    try:
        return board.parse_san(raw)
    except ValueError:
        try:
            move = chess.Move.from_uci(raw)
        except ValueError as exc:
            raise ValueError("Use SAN like e4/Nf3 or UCI like e2e4.") from exc
        if move not in board.legal_moves:
            raise ValueError("That move is not legal in this position.")
        return move


def play_against_engine(args: argparse.Namespace) -> None:
    board = chess.Board()
    rng = random.Random(args.seed)
    print("Handcrafted Python prototype (the browser uses local Stockfish 10).")
    print("You are White. Enter moves as SAN (e4, Nf3) or UCI (e2e4).")
    print("Type 'quit' to leave.\n")

    while not board.is_game_over(claim_draw=True):
        print(board)
        print(f"\nMove {board.fullmove_number}; {'White' if board.turn else 'Black'} to move.")

        if board.turn == chess.WHITE:
            raw = input("Your move: ").strip()
            if raw.lower() in {"quit", "exit", "resign"}:
                print("Game stopped.")
                return
            try:
                move = parse_human_move(board, raw)
            except ValueError as exc:
                print(f"Invalid move: {exc}\n")
                continue
            board.push(move)
        else:
            choice = choose_move(
                board,
                depth=args.depth,
                temperature_cp=args.temperature,
                max_loss_cp=args.max_loss,
                rng=rng,
            )
            if choice.move is None:
                break
            san = board.san(choice.move)
            board.push(choice.move)
            print(
                f"Engine: {san} | searched {choice.nodes:,} nodes "
                f"| {choice.candidates} candidate moves "
                f"| score {choice.best_score_cp} cp\n"
            )

    print(board)
    print("\nGame over:", board.result(claim_draw=True))


def perft(board: chess.Board, depth: int) -> int:
    """Count legal move paths to verify move-generation integration."""
    if depth == 0:
        return 1
    total = 0
    for move in list(board.legal_moves):
        board.push(move)
        total += perft(board, depth - 1)
        board.pop()
    return total


def run_tests() -> None:
    board = chess.Board()
    assert len(list(board.legal_moves)) == 20
    assert perft(board, 2) == 400
    assert perft(board, 3) == 8902

    board.reset()
    for san in ("f3", "e5", "g4", "Qh4#"):
        board.push_san(san)
    assert board.is_checkmate()
    assert Searcher().negamax(board, 3, -1_000_000, 1_000_000, 0) == -MATE_SCORE

    white_to_move = chess.Board("4k3/8/8/8/8/8/8/3QK3 w - - 0 1")
    black_to_move = chess.Board("4k3/8/8/8/8/8/8/3QK3 b - - 0 1")
    assert evaluate(white_to_move) > 0
    assert evaluate(black_to_move) < 0

    board = chess.Board()
    choice = choose_move(board, depth=2, temperature_cp=0, max_loss_cp=0, rng=random.Random(1))
    assert choice.move in board.legal_moves

    checked = chess.Board("4k3/8/8/8/8/8/4R3/4K3 b - - 0 1")
    assert checked.is_check()
    checked_score = Searcher(evaluator=lambda _: 1234).quiescence(
        checked, -1_000_000, 1_000_000, 0, 6
    )
    assert checked_score != 1234, "Quiescence must not stand pat while in check."

    print("Python prototype checks passed.")
    print("Start-position perft: depth 2 = 400; depth 3 = 8,902")
    print("Mate score, side-to-move evaluation, legal move, and check evasions: passed")


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description="Handcrafted Python chess-engine prototype")
    subparsers = parser.add_subparsers(dest="command", required=True)

    play_parser = subparsers.add_parser("play", help="play against the Python prototype")
    play_parser.add_argument("--depth", type=int, default=2)
    play_parser.add_argument("--temperature", type=float, default=8.0)
    play_parser.add_argument("--max-loss", type=int, default=25)
    play_parser.add_argument("--seed", type=int, default=42)
    play_parser.set_defaults(func=play_against_engine)

    test_parser = subparsers.add_parser("test", help="run rule-based engine checks")
    test_parser.set_defaults(func=lambda _: run_tests())
    return parser


def main() -> None:
    parser = build_parser()
    args = parser.parse_args()
    if hasattr(args, "depth") and args.depth < 1:
        parser.error("--depth must be at least 1")
    if hasattr(args, "temperature") and args.temperature < 0:
        parser.error("--temperature cannot be negative")
    if hasattr(args, "max_loss") and args.max_loss < 0:
        parser.error("--max-loss cannot be negative")
    args.func(args)


if __name__ == "__main__":
    main()
