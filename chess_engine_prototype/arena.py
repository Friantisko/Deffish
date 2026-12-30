"""Paired-color evaluator tournament using a varied, deterministic opening suite.

Each pair uses one opening position twice: A plays White in the first game,
then Black in the second. Different pairs use different opening lines so
reproducible, no-randomness matches do not merely replay the same two games.
"""
from __future__ import annotations

import argparse
import csv
from datetime import datetime
from pathlib import Path

import chess
import chess.pgn

from engine import choose_move
from neural_evaluator import make_evaluator


# SAN lines are validated when used. They are prepended to the PGN so every
# saved game is independently replayable from the normal initial position.
OPENINGS: list[tuple[str, tuple[str, ...]]] = [
    ("Ruy Lopez", ("e4", "e5", "Nf3", "Nc6", "Bb5", "a6", "Ba4", "Nf6")),
    ("Sicilian Defence", ("e4", "c5", "Nf3", "d6", "d4", "cxd4", "Nxd4", "Nf6", "Nc3", "a6")),
    ("Queen's Gambit Declined", ("d4", "d5", "c4", "e6", "Nc3", "Nf6", "Bg5", "Be7", "e3", "O-O")),
    ("French Defence", ("e4", "e6", "d4", "d5", "Nc3", "Nf6", "e5", "Nfd7")),
    ("Caro-Kann Defence", ("e4", "c6", "d4", "d5", "Nc3", "dxe4", "Nxe4")),
    ("King's Indian Defence", ("d4", "Nf6", "c4", "g6", "Nc3", "Bg7", "e4", "d6")),
    ("English Opening", ("c4", "e5", "Nc3", "Nf6", "g3", "d5", "cxd5", "Nxd5", "Bg2")),
    ("Reti Opening", ("Nf3", "d5", "g3", "Nf6", "Bg2", "e6", "O-O", "Be7")),
]


def play_one_game(
    game_number: int,
    evaluator_a,
    evaluator_b,
    a_is_white: bool,
    depth: int,
    max_plies: int,
    opening_name: str,
    opening_san: tuple[str, ...],
) -> tuple[float, str, int, chess.pgn.Game, str]:
    board = chess.Board()
    game = chess.pgn.Game()
    game.headers["Event"] = "Prototype Evaluator Comparison"
    game.headers["Site"] = "Local computer"
    game.headers["Date"] = datetime.now().strftime("%Y.%m.%d")
    game.headers["Round"] = str(game_number)
    game.headers["White"] = "Evaluator A" if a_is_white else "Evaluator B"
    game.headers["Black"] = "Evaluator B" if a_is_white else "Evaluator A"
    game.headers["Opening"] = opening_name
    game.headers["Result"] = "*"
    node = game

    # Replay the same fixed opening in both games of a color-reversed pair.
    # Opening moves are recorded in the PGN and count toward total plies.
    try:
        for san in opening_san:
            move = board.parse_san(san)
            node = node.add_variation(move)
            board.push(move)
    except ValueError as exc:
        raise RuntimeError(f"Invalid SAN in opening {opening_name!r}: {san!r}") from exc

    opening_fen = board.fen()
    plies = len(opening_san)

    while not board.is_game_over(claim_draw=True) and plies < max_plies:
        a_to_move = board.turn == chess.WHITE if a_is_white else board.turn == chess.BLACK
        evaluator = evaluator_a if a_to_move else evaluator_b
        choice = choose_move(
            board,
            depth=depth,
            temperature_cp=0,
            max_loss_cp=0,
            evaluator=evaluator,
        )
        if choice.move is None:
            break
        node = node.add_variation(choice.move)
        board.push(choice.move)
        plies += 1

    outcome = board.outcome(claim_draw=True)
    if outcome is None:
        result = "1/2-1/2"
        termination = "Match move limit"
    else:
        result = outcome.result()
        termination = outcome.termination.name.replace("_", " ")

    game.headers["Result"] = result
    game.headers["Termination"] = termination

    white_score = {"1-0": 1.0, "0-1": 0.0, "1/2-1/2": 0.5}[result]
    score_a = white_score if a_is_white else 1.0 - white_score
    return score_a, result, plies, game, opening_fen


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description="Compare chess evaluators using diverse openings and paired colors."
    )
    parser.add_argument("--games", type=int, default=8, help="Must be even; each opening is tested with reversed colors")
    parser.add_argument("--depth", type=int, default=2)
    parser.add_argument("--max-plies", type=int, default=180)
    parser.add_argument("--model", default="models/value_net.pt")
    parser.add_argument("--nn-scale", type=int, default=800)
    parser.add_argument("--nn-weight", type=float, default=0.25)
    parser.add_argument("--device", choices=("auto", "cpu", "cuda"), default="auto")
    parser.add_argument("--a", choices=("classical", "neural", "hybrid"), default="classical")
    parser.add_argument("--b", choices=("classical", "neural", "hybrid"), default="hybrid")
    parser.add_argument("--out", default="matches")
    return parser


def main() -> None:
    args = build_parser().parse_args()
    if args.games < 2 or args.games % 2:
        raise SystemExit("Use an even --games value of at least 2 so both engines play both colors.")
    if args.depth < 1 or args.max_plies < 1 or args.nn_scale <= 0:
        raise SystemExit("Depth, max plies, and neural scale must be positive.")
    if not 0.0 <= args.nn_weight <= 1.0:
        raise SystemExit("--nn-weight must be between 0 and 1.")

    common = {
        "model_path": args.model,
        "nn_scale": args.nn_scale,
        "nn_weight": args.nn_weight,
        "device": args.device,
    }
    evaluator_a = make_evaluator(mode=args.a, **common)
    evaluator_b = make_evaluator(mode=args.b, **common)

    output_dir = Path(args.out)
    output_dir.mkdir(parents=True, exist_ok=True)
    stamp = datetime.now().strftime("%Y%m%d-%H%M%S")
    pgn_path = output_dir / f"arena_{stamp}.pgn"
    csv_path = output_dir / f"arena_{stamp}.csv"

    scores: list[float] = []
    wins = draws = losses = 0
    rows: list[dict[str, object]] = []

    pair_count = args.games // 2
    print(f"Engine A: {args.a}")
    print(f"Engine B: {args.b}")
    print(f"Depth: {args.depth}; games: {args.games}; {pair_count} opening pairs")
    print("Each pair repeats one opening with colors reversed.")
    if args.a != "classical" or args.b != "classical":
        print(f"Model: {args.model}")
        print(f"Neural scale: {args.nn_scale} search units (not centipawns)")
    if args.a == "hybrid" or args.b == "hybrid":
        print(f"Hybrid neural weight: {args.nn_weight:.2f}")
    print("Randomness: disabled; different opening positions prevent duplicate games.\n")

    with pgn_path.open("w", encoding="utf-8") as pgn_file:
        for game_number in range(1, args.games + 1):
            pair_index = (game_number - 1) // 2
            opening_name, opening_san = OPENINGS[pair_index % len(OPENINGS)]
            a_is_white = game_number % 2 == 1
            score_a, result, plies, game, opening_fen = play_one_game(
                game_number, evaluator_a, evaluator_b, a_is_white,
                args.depth, args.max_plies, opening_name, opening_san,
            )
            game.headers["White"] = f"A ({args.a})" if a_is_white else f"B ({args.b})"
            game.headers["Black"] = f"B ({args.b})" if a_is_white else f"A ({args.a})"
            game.headers["OpeningFEN"] = opening_fen
            pgn_file.write(str(game) + "\n\n")
            scores.append(score_a)
            if score_a == 1.0:
                wins += 1
                outcome_a = "win"
            elif score_a == 0.5:
                draws += 1
                outcome_a = "draw"
            else:
                losses += 1
                outcome_a = "loss"
            rows.append({
                "game": game_number,
                "pair": pair_index + 1,
                "opening": opening_name,
                "A_color": "White" if a_is_white else "Black",
                "result": result,
                "A_result": outcome_a,
                "A_score": score_a,
                "plies_including_opening": plies,
                "termination": game.headers["Termination"],
                "opening_fen": opening_fen,
            })
            print(
                f"Game {game_number}/{args.games}: {opening_name} | "
                f"A as {'White' if a_is_white else 'Black'} | PGN {result} | "
                f"A {outcome_a} | {plies} total plies"
            )

    with csv_path.open("w", newline="", encoding="utf-8") as csv_file:
        writer = csv.DictWriter(csv_file, fieldnames=list(rows[0].keys()))
        writer.writeheader()
        writer.writerows(rows)

    total_score = sum(scores)
    print("\nMatch complete.")
    print(f"A score: {total_score:.1f}/{args.games} ({100 * total_score / args.games:.1f}%)")
    print(f"A wins: {wins}; draws: {draws}; losses: {losses}")
    print("PGN:", pgn_path.resolve())
    print("CSV:", csv_path.resolve())
    print("Interpretation: this is a small head-to-head sample, not an Elo rating.")


if __name__ == "__main__":
    main()
