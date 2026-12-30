from __future__ import annotations

import argparse
from pathlib import Path

import torch
import chess

from encoder import encode_board
from network import ValueNetwork


def main() -> None:
    parser = argparse.ArgumentParser(description="Evaluate one FEN with the trained neural network.")
    parser.add_argument("--fen", default=chess.STARTING_FEN, help="Quoted FEN. Defaults to the normal starting position.")
    parser.add_argument("--model", default="models/value_net.pt")
    args = parser.parse_args()

    model_path = Path(args.model)
    if not model_path.is_file():
        raise SystemExit(f"Model not found: {model_path}. Run train_model.bat first.")
    board = chess.Board(args.fen)
    if not board.is_valid():
        raise SystemExit("The supplied FEN is not a valid chess position.")

    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    checkpoint = torch.load(model_path, map_location=device, weights_only=False)
    if checkpoint.get("architecture") != "ValueNetwork-v1" or checkpoint.get("encoder_version") != 1:
        raise SystemExit("Unsupported model or encoder version.")
    model = ValueNetwork(channels=int(checkpoint["channels"]), residual_blocks=int(checkpoint["blocks"]))
    model.load_state_dict(checkpoint["model_state"])
    model.to(device).eval()

    features = torch.from_numpy(encode_board(board)).unsqueeze(0).to(device)
    with torch.no_grad():
        value = float(model(features).item())
    side = "White" if board.turn == chess.WHITE else "Black"
    print(f"Position: {board.fen()}")
    print(f"Side to move: {side}")
    print(f"Network output: {value:+.4f}")
    print("Interpretation: positive = favorable to the side to move; negative = unfavorable.")
    print("This is an experimental self-play outcome estimate, not centipawns or a calibrated win probability.")


if __name__ == "__main__":
    main()
