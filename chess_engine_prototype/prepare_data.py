from __future__ import annotations

import argparse
import csv
import json
import random
from collections import Counter
from pathlib import Path
from typing import Any

import chess
import chess.pgn


def read_pgn(path: Path) -> list[chess.pgn.Game]:
    games: list[chess.pgn.Game] = []
    with path.open("r", encoding="utf-8-sig") as handle:
        while True:
            game = chess.pgn.read_game(handle)
            if game is None:
                break
            if game.errors:
                raise ValueError(f"PGN game {len(games) + 1} has parse errors: {game.errors}")
            games.append(game)
    return games


def read_position_groups(path: Path) -> list[list[dict[str, Any]]]:
    """Group the legacy JSONL by contiguous local game number.

    Older prototype runs reused game numbers 1..N on each run. Since records
    are appended in PGN order, a change in the local game number marks a new
    game. Newer records also carry globally unique game_id values.
    """
    groups: list[list[dict[str, Any]]] = []
    current_key: tuple[str, str] | None = None

    with path.open("r", encoding="utf-8-sig") as handle:
        for line_number, raw in enumerate(handle, start=1):
            if not raw.strip():
                continue
            try:
                record = json.loads(raw)
            except json.JSONDecodeError as exc:
                raise ValueError(f"Invalid JSON on line {line_number}: {exc}") from exc

            if not isinstance(record, dict):
                raise ValueError(f"Line {line_number} is not a JSON object.")

            if record.get("game_id"):
                key = ("id", str(record["game_id"]))
            elif "game" in record:
                key = ("legacy", str(record["game"]))
            else:
                raise ValueError(f"Line {line_number} has neither game_id nor game.")

            if not groups or key != current_key:
                groups.append([])
                current_key = key
            groups[-1].append(record)

    return groups


def prepare(args: argparse.Namespace) -> None:
    pgn_path = Path(args.pgn)
    positions_path = Path(args.positions)
    output_dir = Path(args.out)

    if not pgn_path.is_file():
        raise FileNotFoundError(f"PGN file not found: {pgn_path}")
    if not positions_path.is_file():
        raise FileNotFoundError(f"Positions file not found: {positions_path}")

    games = read_pgn(pgn_path)
    position_groups = read_position_groups(positions_path)

    if len(games) != len(position_groups):
        raise ValueError(
            "Game count mismatch. Found "
            f"{len(games)} PGN games but {len(position_groups)} position groups. "
            "Do not edit either source file before preparing the data."
        )

    prepared_games: list[dict[str, Any]] = []
    excluded_records: list[dict[str, Any]] = []
    all_records = 0
    termination_counts: Counter[str] = Counter()
    result_counts: Counter[str] = Counter()
    unique_fens: set[str] = set()

    for index, (game, records) in enumerate(zip(games, position_groups), start=1):
        headers = game.headers
        result = headers.get("Result", "*")
        termination = headers.get("Termination", "Unknown")
        plies = sum(1 for _ in game.mainline_moves())
        all_records += len(records)
        termination_counts[termination] += 1
        result_counts[result] += 1

        if len(records) != plies:
            raise ValueError(
                f"Game {index}: PGN has {plies} plies but JSONL has {len(records)} positions. "
                "The two files may not belong to the same set of self-play runs."
            )

        is_cutoff = termination.strip().lower() == "prototype move limit"
        clean_records: list[dict[str, Any]] = []

        for row_number, record in enumerate(records, start=1):
            fen = record.get("fen")
            value = record.get("value")
            if not isinstance(fen, str):
                raise ValueError(f"Game {index}, row {row_number}: missing FEN string.")
            if value not in (-1, 0, 1):
                raise ValueError(f"Game {index}, row {row_number}: value must be -1, 0 or 1.")
            if record.get("result") != result:
                raise ValueError(
                    f"Game {index}, row {row_number}: JSON result does not match PGN result."
                )

            try:
                board = chess.Board(fen)
            except ValueError as exc:
                raise ValueError(f"Game {index}, row {row_number}: invalid FEN: {exc}") from exc
            if not board.is_valid():
                raise ValueError(f"Game {index}, row {row_number}: FEN is not a valid chess position.")

            unique_fens.add(fen)
            enriched = dict(record)
            enriched["game_id"] = index
            enriched["source_game_number"] = record.get("game")
            enriched["termination"] = termination
            clean_records.append(enriched)

        prepared_games.append(
            {
                "game_id": index,
                "result": result,
                "termination": termination,
                "plies": plies,
                "cutoff": is_cutoff,
                "records": clean_records,
            }
        )

        if is_cutoff:
            excluded_records.extend(clean_records)

    eligible_games = [game for game in prepared_games if not game["cutoff"]]
    if len(eligible_games) < 2:
        raise ValueError("At least two non-cutoff games are needed for a train/validation split.")

    rng = random.Random(args.seed)
    shuffled_ids = [game["game_id"] for game in eligible_games]
    rng.shuffle(shuffled_ids)
    validation_count = max(1, round(len(shuffled_ids) * args.validation_fraction))
    validation_ids = set(shuffled_ids[:validation_count])

    train_records: list[dict[str, Any]] = []
    validation_records: list[dict[str, Any]] = []
    for game in eligible_games:
        if game["game_id"] in validation_ids:
            validation_records.extend(game["records"])
        else:
            train_records.extend(game["records"])

    output_dir.mkdir(parents=True, exist_ok=True)
    train_path = output_dir / "train.jsonl"
    validation_path = output_dir / "validation.jsonl"
    excluded_path = output_dir / "excluded_move_limit.jsonl"
    manifest_path = output_dir / "game_manifest.csv"
    summary_path = output_dir / "summary.json"

    def write_jsonl(path: Path, rows: list[dict[str, Any]]) -> None:
        with path.open("w", encoding="utf-8") as handle:
            for row in rows:
                handle.write(json.dumps(row, ensure_ascii=False) + "\n")

    write_jsonl(train_path, train_records)
    write_jsonl(validation_path, validation_records)
    write_jsonl(excluded_path, excluded_records)

    with manifest_path.open("w", newline="", encoding="utf-8") as handle:
        writer = csv.DictWriter(
            handle,
            fieldnames=["game_id", "result", "termination", "plies", "cutoff", "positions"],
        )
        writer.writeheader()
        for game in prepared_games:
            writer.writerow(
                {
                    "game_id": game["game_id"],
                    "result": game["result"],
                    "termination": game["termination"],
                    "plies": game["plies"],
                    "cutoff": game["cutoff"],
                    "positions": len(game["records"]),
                }
            )

    summary = {
        "games_total": len(prepared_games),
        "games_kept": len(eligible_games),
        "games_excluded_move_limit": len(prepared_games) - len(eligible_games),
        "positions_total": all_records,
        "positions_unique_fen": len(unique_fens),
        "positions_train": len(train_records),
        "positions_validation": len(validation_records),
        "positions_excluded_move_limit": len(excluded_records),
        "results": dict(result_counts),
        "terminations": dict(termination_counts),
        "train_game_ids": sorted(game["game_id"] for game in eligible_games if game["game_id"] not in validation_ids),
        "validation_game_ids": sorted(validation_ids),
        "validation_fraction_by_game": args.validation_fraction,
        "split_seed": args.seed,
        "note": "Labels are self-play game outcomes from an early engine, not expert evaluations.",
    }
    summary_path.write_text(json.dumps(summary, indent=2), encoding="utf-8")

    print("Data preparation finished.")
    print(f"PGN games: {len(prepared_games)}")
    print(f"Total position records audited: {all_records}")
    print(f"Unique FEN strings: {len(unique_fens)}")
    print(f"Complete games kept: {len(eligible_games)}")
    print(f"Move-limit games excluded: {len(prepared_games) - len(eligible_games)}")
    print(f"Training positions: {len(train_records)}")
    print(f"Validation positions: {len(validation_records)}")
    print(f"Excluded positions: {len(excluded_records)}")
    print("Termination types:", dict(termination_counts))
    print("Output folder:", output_dir.resolve())
    print("Important: validation is only a rough check because all games were generated by the same weak engine.")


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description="Audit self-play files, exclude truncated games, and split by game."
    )
    parser.add_argument("--pgn", default="data/selfplay_games.pgn")
    parser.add_argument("--positions", default="data/positions.jsonl")
    parser.add_argument("--out", default="data/prepared")
    parser.add_argument("--seed", type=int, default=20261230)
    parser.add_argument("--validation-fraction", type=float, default=0.20)
    return parser


def main() -> None:
    parser = build_parser()
    args = parser.parse_args()
    if not 0.05 <= args.validation_fraction <= 0.5:
        parser.error("--validation-fraction must be between 0.05 and 0.5")
    try:
        prepare(args)
    except (OSError, ValueError) as exc:
        parser.exit(1, f"ERROR: {exc}\n")


if __name__ == "__main__":
    main()
