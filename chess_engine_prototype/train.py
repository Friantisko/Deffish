from __future__ import annotations

import argparse
import json
import random
import sys
from collections import defaultdict
from pathlib import Path
from typing import Any

import chess
import numpy as np
import torch
from torch import nn
from torch.utils.data import DataLoader, TensorDataset

from encoder import encode_fen
from network import ValueNetwork


def read_jsonl(path: Path) -> list[dict[str, Any]]:
    if not path.is_file():
        raise FileNotFoundError(f"Dataset not found: {path}\nRun prepare_data.bat first.")
    records: list[dict[str, Any]] = []
    with path.open("r", encoding="utf-8-sig") as handle:
        for line_no, line in enumerate(handle, 1):
            if not line.strip():
                continue
            try:
                row = json.loads(line)
            except json.JSONDecodeError as exc:
                raise ValueError(f"Invalid JSON in {path}, line {line_no}: {exc}") from exc
            if not isinstance(row, dict) or not isinstance(row.get("fen"), str):
                raise ValueError(f"Invalid record in {path}, line {line_no}: expected an object with a FEN.")
            value = row.get("value")
            if isinstance(value, bool) or not isinstance(value, (int, float)) or not -1 <= value <= 1:
                raise ValueError(f"Invalid value in {path}, line {line_no}: expected a number from -1 to 1.")
            records.append(row)
    return records


def prepare_unique_dataset(train_path: Path, val_path: Path, out_dir: Path, seed: int, val_fraction: float):
    """Merge prepared game splits, group identical network inputs, then re-split.

    The initial board occurs in every self-play game. A game-only split therefore
    leaks identical inputs into both folds. We average labels for exactly identical
    encoded positions and split those unique feature tensors instead.
    """
    raw = read_jsonl(train_path) + read_jsonl(val_path)
    groups: dict[bytes, dict[str, Any]] = {}
    for i, row in enumerate(raw, 1):
        x = encode_fen(row["fen"])
        key = x.tobytes()
        if key not in groups:
            groups[key] = {"x": x, "fen": row["fen"], "values": [], "source_games": set()}
        groups[key]["values"].append(float(row["value"]))
        if row.get("game_id") is not None:
            groups[key]["source_games"].add(str(row["game_id"]))

    unique_rows = []
    for item in groups.values():
        unique_rows.append({
            "fen": item["fen"],
            "value": float(sum(item["values"]) / len(item["values"])),
            "samples_averaged": len(item["values"]),
            "source_game_count": len(item["source_games"]),
        })

    random.Random(seed).shuffle(unique_rows)
    val_count = max(1, round(len(unique_rows) * val_fraction))
    val_rows = unique_rows[:val_count]
    train_rows = unique_rows[val_count:]
    if not train_rows:
        raise ValueError("Not enough unique positions to create a training set.")

    out_dir.mkdir(parents=True, exist_ok=True)
    def write_rows(path: Path, rows: list[dict[str, Any]]) -> None:
        with path.open("w", encoding="utf-8") as handle:
            for row in rows:
                handle.write(json.dumps(row, ensure_ascii=False) + "\n")

    write_rows(out_dir / "train_unique.jsonl", train_rows)
    write_rows(out_dir / "validation_unique.jsonl", val_rows)
    return train_rows, val_rows, len(raw)


def rows_to_tensors(rows: list[dict[str, Any]]) -> tuple[torch.Tensor, torch.Tensor]:
    features = np.stack([encode_fen(row["fen"]) for row in rows]).astype(np.float32, copy=False)
    labels = np.asarray([float(row["value"]) for row in rows], dtype=np.float32)
    return torch.from_numpy(features), torch.from_numpy(labels)


def evaluate(model: nn.Module, loader: DataLoader, loss_fn: nn.Module, device: torch.device) -> float:
    model.eval()
    total_loss = 0.0
    total_items = 0
    with torch.no_grad():
        for features, labels in loader:
            features = features.to(device)
            labels = labels.to(device)
            predictions = model(features)
            loss = loss_fn(predictions, labels)
            total_loss += float(loss.item()) * len(labels)
            total_items += len(labels)
    return total_loss / max(total_items, 1)


def run_training(args: argparse.Namespace) -> None:
    random.seed(args.seed)
    np.random.seed(args.seed)
    torch.manual_seed(args.seed)
    if torch.cuda.is_available():
        torch.cuda.manual_seed_all(args.seed)
    torch.set_num_threads(max(1, min(args.threads, 4)))

    train_rows, val_rows, raw_count = prepare_unique_dataset(
        Path(args.train), Path(args.validation), Path(args.dedup_out), args.seed, args.validation_fraction
    )
    print(f"Raw prepared positions: {raw_count}")
    print(f"Unique encoded positions: {len(train_rows) + len(val_rows)}")
    print(f"Training positions: {len(train_rows)}")
    print(f"Validation positions: {len(val_rows)}")
    print("Exact duplicate feature tensors: grouped and their outcomes averaged.")

    x_train, y_train = rows_to_tensors(train_rows)
    x_val, y_val = rows_to_tensors(val_rows)
    device = torch.device("cuda" if args.device == "auto" and torch.cuda.is_available() else "cpu")
    if args.device == "cpu":
        device = torch.device("cpu")
    elif args.device == "cuda":
        if not torch.cuda.is_available():
            raise RuntimeError("CUDA was requested, but PyTorch cannot see a CUDA GPU. Use --device auto or cpu.")
        device = torch.device("cuda")

    train_loader = DataLoader(TensorDataset(x_train, y_train), batch_size=args.batch_size, shuffle=True, num_workers=0)
    val_loader = DataLoader(TensorDataset(x_val, y_val), batch_size=args.batch_size, shuffle=False, num_workers=0)

    model = ValueNetwork(channels=args.channels, residual_blocks=args.blocks).to(device)
    optimizer = torch.optim.AdamW(model.parameters(), lr=args.learning_rate, weight_decay=1e-4)
    loss_fn = nn.MSELoss()
    baseline = float(torch.mean((y_val - y_train.mean()) ** 2).item())
    print(f"Device: {device}")
    print(f"Validation MSE for constant-mean baseline: {baseline:.5f}")
    print(f"Model parameters: {sum(p.numel() for p in model.parameters()):,}")

    model_dir = Path(args.model_dir)
    model_dir.mkdir(parents=True, exist_ok=True)
    checkpoint_path = model_dir / "value_net.pt"
    history: list[dict[str, float]] = []
    best_val = float("inf")
    best_epoch = 0
    stale_epochs = 0

    for epoch in range(1, args.epochs + 1):
        model.train()
        running = 0.0
        seen = 0
        for features, labels in train_loader:
            features = features.to(device)
            labels = labels.to(device)
            optimizer.zero_grad(set_to_none=True)
            predictions = model(features)
            loss = loss_fn(predictions, labels)
            loss.backward()
            nn.utils.clip_grad_norm_(model.parameters(), max_norm=1.0)
            optimizer.step()
            running += float(loss.item()) * len(labels)
            seen += len(labels)

        train_mse = running / max(seen, 1)
        val_mse = evaluate(model, val_loader, loss_fn, device)
        history.append({"epoch": epoch, "train_mse": train_mse, "validation_mse": val_mse})
        print(f"Epoch {epoch:02d}/{args.epochs}: train MSE={train_mse:.5f} | validation MSE={val_mse:.5f}")

        if val_mse < best_val - 1e-6:
            best_val = val_mse
            best_epoch = epoch
            stale_epochs = 0
            torch.save({
                "architecture": "ValueNetwork-v1",
                "encoder_version": 1,
                "channels": args.channels,
                "blocks": args.blocks,
                "model_state": model.state_dict(),
                "best_epoch": best_epoch,
                "best_validation_mse": best_val,
            }, checkpoint_path)
        else:
            stale_epochs += 1
            if stale_epochs >= args.patience:
                print(f"Early stopping: validation loss did not improve for {args.patience} epochs.")
                break

    metadata = {
        "architecture": "ValueNetwork-v1",
        "encoder_version": 1,
        "raw_prepared_positions": raw_count,
        "unique_positions": len(train_rows) + len(val_rows),
        "train_positions": len(train_rows),
        "validation_positions": len(val_rows),
        "seed": args.seed,
        "device": str(device),
        "best_epoch": best_epoch,
        "best_validation_mse": best_val,
        "constant_mean_validation_mse": baseline,
        "epochs_completed": len(history),
        "target_note": "Average self-play game outcome from side-to-move perspective; not an expert evaluation or calibrated win probability.",
        "history": history,
    }
    (model_dir / "training_summary.json").write_text(json.dumps(metadata, indent=2), encoding="utf-8")
    print("\nTraining finished.")
    print("Best checkpoint:", checkpoint_path.resolve())
    print("Summary:", (model_dir / "training_summary.json").resolve())
    print(f"Best validation MSE: {best_val:.5f} at epoch {best_epoch}")
    if best_val >= baseline:
        print("WARNING: the model did not beat the constant-mean validation baseline. Do not integrate it into search yet.")
    else:
        print("The model beat the simple constant-mean baseline on this validation split. This is only an initial pipeline check.")


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description="Train the first chess position value network.")
    parser.add_argument("--train", default="data/prepared/train.jsonl")
    parser.add_argument("--validation", default="data/prepared/validation.jsonl")
    parser.add_argument("--dedup-out", default="data/training_deduplicated")
    parser.add_argument("--model-dir", default="models")
    parser.add_argument("--epochs", type=int, default=30)
    parser.add_argument("--batch-size", type=int, default=64)
    parser.add_argument("--learning-rate", type=float, default=0.001)
    parser.add_argument("--channels", type=int, default=32)
    parser.add_argument("--blocks", type=int, default=3)
    parser.add_argument("--patience", type=int, default=6)
    parser.add_argument("--validation-fraction", type=float, default=0.20)
    parser.add_argument("--seed", type=int, default=20261230)
    parser.add_argument("--device", choices=["auto", "cpu", "cuda"], default="auto")
    parser.add_argument("--threads", type=int, default=2)
    return parser


def main() -> None:
    parser = build_parser()
    args = parser.parse_args()
    if args.epochs < 1 or args.batch_size < 1 or args.channels < 4 or args.blocks < 1:
        parser.error("epochs, batch-size, blocks must be positive; channels must be at least 4.")
    if args.channels % 4:
        parser.error("--channels must be divisible by 4.")
    if not 0.05 <= args.validation_fraction <= 0.5:
        parser.error("--validation-fraction must be between 0.05 and 0.5.")
    try:
        run_training(args)
    except (OSError, ValueError, RuntimeError) as exc:
        print(f"ERROR: {exc}", file=sys.stderr)
        raise SystemExit(1)


if __name__ == "__main__":
    main()
