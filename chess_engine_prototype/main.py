from __future__ import annotations

import argparse
import json
import random
import uuid
from datetime import datetime
from pathlib import Path

import chess
import chess.pgn

from engine import Searcher, choose_move


def create_evaluator(args):
    """Load the chosen evaluator once, rather than once per searched node."""
    from neural_evaluator import make_evaluator

    return make_evaluator(
        mode=args.eval_mode,
        model_path=args.model,
        nn_scale=args.nn_scale,
        nn_weight=args.nn_weight,
        device=args.device,
    )


def print_evaluator_info(args) -> None:
    print(f"Evaluation mode: {args.eval_mode}")
    if args.eval_mode != "classical":
        print(f"Neural model: {args.model}")
        print(f"Neural output scale: {args.nn_scale} search units (not centipawns)")
        if args.eval_mode == "hybrid":
            print(f"Neural blend weight: {args.nn_weight:.2f}")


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
    evaluator = create_evaluator(args)
    print_evaluator_info(args)
    print("You are White. Enter moves as SAN (e4, Nf3) or UCI (e2e4).")
    print("Type 'quit' to leave. This is an experimental, unrated engine.\n")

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
                evaluator=evaluator,
            )
            if choice.move is None:
                break
            san = board.san(choice.move)
            board.push(choice.move)
            score_unit = "cp" if args.eval_mode == "classical" else "search units"
            print(
                f"Engine: {san} | searched {choice.nodes:,} nodes "
                f"| root candidates within limit: {choice.candidates} "
                f"| best score: {choice.best_score_cp} {score_unit}\n"
            )

    print(board)
    print("\nGame over:", board.result(claim_draw=True))
    outcome = board.outcome(claim_draw=True)
    if outcome:
        print("Reason:", outcome.termination.name.replace("_", " ").lower())


def perft(board: chess.Board, depth: int) -> int:
    """Count legal move paths; useful for checking move-generation integration."""
    if depth == 0:
        return 1
    total = 0
    for move in list(board.legal_moves):
        board.push(move)
        total += perft(board, depth - 1)
        board.pop()
    return total


def run_tests(model_path: str | None = None) -> None:
    board = chess.Board()
    assert len(list(board.legal_moves)) == 20
    assert perft(board, 2) == 400

    board.reset()
    for san in ("f3", "e5", "g4", "Qh4#"):
        board.push_san(san)
    assert board.is_checkmate()

    board = chess.Board()
    choice = choose_move(
        board,
        depth=1,
        temperature_cp=0,
        max_loss_cp=0,
        rng=random.Random(1),
    )
    assert choice.move in board.legal_moves

    checked = chess.Board("4k3/8/8/8/8/8/4R3/4K3 b - - 0 1")
    assert checked.is_check()
    checked_score = Searcher(evaluator=lambda _: 1234).quiescence(
        checked, -1_000_000, 1_000_000, 0, 6
    )
    assert checked_score != 1234, "Quiescence must not stand pat while in check."
    print("All prototype checks passed.")
    print("Start-position legal moves: 20")
    print("Start-position perft depth 2: 400")
    print("Engine returns a legal move: yes")
    print("Checkmate detection: yes")
    print("Quiescence check evasion at the ply limit: yes")

    if model_path:
        from neural_evaluator import NeuralValueEvaluator

        neural = NeuralValueEvaluator(model_path=model_path)
        white_to_move = chess.Board("4k3/8/8/8/8/8/8/3QK3 w - - 0 1")
        black_to_move = chess.Board("4k3/8/8/8/8/8/8/3QK3 b - - 0 1")
        white_score = neural(white_to_move)
        black_score = neural(black_to_move)
        assert white_score > 0, f"Expected positive score, got {white_score}"
        assert black_score < 0, f"Expected negative score, got {black_score}"
        print("Neural model loads: yes")
        print(f"Queen-up material sanity check (White to move): {white_score:+d}")
        print(f"Queen-up material sanity check (Black to move): {black_score:+d}")
        print("Neural side-to-move perspective: passed")


def count_jsonl_rows(path: Path) -> int:
    if not path.exists():
        return 0
    with path.open("r", encoding="utf-8") as handle:
        return sum(1 for line in handle if line.strip())


def self_play(args: argparse.Namespace) -> None:
    output_dir = Path(args.out)
    output_dir.mkdir(parents=True, exist_ok=True)
    pgn_path = output_dir / "selfplay_games.pgn"
    data_path = output_dir / "positions.jsonl"

    batch_positions = 0
    results_count = {"1-0": 0, "0-1": 0, "1/2-1/2": 0}
    run_id = f"{datetime.now().strftime('%Y%m%d-%H%M%S')}-{uuid.uuid4().hex[:8]}"
    evaluator = create_evaluator(args)
    print_evaluator_info(args)

    with pgn_path.open("a", encoding="utf-8") as pgn_file, data_path.open(
        "a", encoding="utf-8"
    ) as data_file:
        for game_number in range(1, args.games + 1):
            board = chess.Board()
            game = chess.pgn.Game()
            game_id = f"{run_id}-{game_number:04d}"
            game.headers["Event"] = "Local Prototype Self-Play"
            game.headers["Site"] = "Local computer"
            game.headers["Date"] = datetime.now().strftime("%Y.%m.%d")
            game.headers["Round"] = game_id
            game.headers["White"] = "PrototypeAI"
            game.headers["Black"] = "PrototypeAI"
            game.headers["Evaluation"] = args.eval_mode
            node = game

            position_records: list[tuple[str, bool]] = []
            rng_white = random.Random(args.seed + game_number * 2)
            rng_black = random.Random(args.seed + game_number * 2 + 1)
            ply = 0

            while not board.is_game_over(claim_draw=True) and ply < args.max_plies:
                position_records.append((board.fen(), board.turn))
                if ply < 16:
                    temperature, max_loss = 55.0, 100
                elif ply < 40:
                    temperature, max_loss = 30.0, 60
                else:
                    temperature, max_loss = 12.0, 30

                rng = rng_white if board.turn == chess.WHITE else rng_black
                choice = choose_move(
                    board,
                    depth=args.depth,
                    temperature_cp=temperature,
                    max_loss_cp=max_loss,
                    rng=rng,
                    evaluator=evaluator,
                )
                if choice.move is None:
                    break
                node = node.add_variation(choice.move)
                board.push(choice.move)
                ply += 1

            outcome = board.outcome(claim_draw=True)
            if outcome is None:
                result = "1/2-1/2"
                game.headers["Termination"] = "Prototype move limit"
            else:
                result = outcome.result()
                game.headers["Termination"] = outcome.termination.name.replace("_", " ")

            game.headers["Result"] = result
            pgn_file.write(str(game) + "\n\n")
            results_count[result] += 1

            white_result = {"1-0": 1, "0-1": -1, "1/2-1/2": 0}[result]
            for fen, side_to_move in position_records:
                value = white_result if side_to_move == chess.WHITE else -white_result
                record = {
                    "fen": fen,
                    "value": value,
                    "result": result,
                    "game": game_number,
                    "game_id": game_id,
                    "termination": game.headers["Termination"],
                    "evaluation": args.eval_mode,
                }
                data_file.write(json.dumps(record) + "\n")
                batch_positions += 1

            print(
                f"Game {game_number}/{args.games}: {result}; "
                f"{ply} plies; saved {len(position_records)} positions"
            )

    total_positions_in_file = count_jsonl_rows(data_path)
    print("\nSelf-play finished.")
    print("PGN:", pgn_path.resolve())
    print("Training-data candidate:", data_path.resolve())
    print("Positions in this batch:", batch_positions)
    print("Total positions in file:", total_positions_in_file)
    print("Results in this batch:", results_count)
    print("Note: move-limit games are marked and excluded by prepare_data.py.")


def add_evaluator_arguments(parser: argparse.ArgumentParser) -> None:
    parser.add_argument(
        "--eval-mode", choices=("classical", "neural", "hybrid"), default="classical",
        help="classical = original evaluator; neural = trained network; hybrid = blend",
    )
    parser.add_argument("--model", default="models/value_net.pt", help="Trained model checkpoint")
    parser.add_argument("--nn-scale", type=int, default=800, help="Map network output to search units; not centipawns")
    parser.add_argument("--nn-weight", type=float, default=0.25, help="Neural share of hybrid evaluation (0 to 1)")
    parser.add_argument("--device", choices=("auto", "cpu", "cuda"), default="auto")


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description="Free local chess-engine prototype")
    subparsers = parser.add_subparsers(dest="command", required=True)

    play_parser = subparsers.add_parser("play", help="play against the prototype")
    play_parser.add_argument("--depth", type=int, default=2)
    play_parser.add_argument("--temperature", type=float, default=8.0)
    play_parser.add_argument("--max-loss", type=int, default=25)
    play_parser.add_argument("--seed", type=int, default=42)
    add_evaluator_arguments(play_parser)
    play_parser.set_defaults(func=play_against_engine)

    selfplay_parser = subparsers.add_parser("selfplay", help="make engine play itself")
    selfplay_parser.add_argument("--games", type=int, default=5)
    selfplay_parser.add_argument("--depth", type=int, default=2)
    selfplay_parser.add_argument("--max-plies", type=int, default=180)
    selfplay_parser.add_argument("--seed", type=int, default=100)
    selfplay_parser.add_argument("--out", type=str, default="data")
    add_evaluator_arguments(selfplay_parser)
    selfplay_parser.set_defaults(func=self_play)

    test_parser = subparsers.add_parser("test", help="run correctness checks")
    test_parser.add_argument("--model", default=None, help="Optionally test a trained model too")
    test_parser.set_defaults(func=lambda args: run_tests(args.model))
    return parser


def main() -> None:
    parser = build_parser()
    args = parser.parse_args()

    if hasattr(args, "depth") and args.depth < 1:
        parser.error("--depth must be at least 1")
    if getattr(args, "games", 1) < 1:
        parser.error("--games must be at least 1")
    if getattr(args, "max_plies", 1) < 1:
        parser.error("--max-plies must be at least 1")
    if hasattr(args, "nn_scale") and args.nn_scale <= 0:
        parser.error("--nn-scale must be positive")
    if hasattr(args, "nn_weight") and not 0 <= args.nn_weight <= 1:
        parser.error("--nn-weight must be between 0 and 1")

    args.func(args)


if __name__ == "__main__":
    main()
