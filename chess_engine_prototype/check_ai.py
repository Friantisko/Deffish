from __future__ import annotations

import torch
import chess

from encoder import encode_board, INPUT_CHANNELS
from network import ValueNetwork


def main() -> None:
    board = chess.Board()
    x = torch.from_numpy(encode_board(board)).unsqueeze(0)
    model = ValueNetwork()
    with torch.no_grad():
        y = model(x)
    assert tuple(x.shape) == (1, INPUT_CHANNELS, 8, 8)
    assert tuple(y.shape) == (1,)
    assert torch.isfinite(y).all().item()
    assert -1.0 <= float(y.item()) <= 1.0
    print("AI environment checks passed.")
    print("PyTorch:", torch.__version__)
    print("CUDA available:", torch.cuda.is_available())
    print("Input shape:", tuple(x.shape))
    print("Output shape:", tuple(y.shape))
    print("Untrained network output:", f"{float(y.item()):+.4f}")


if __name__ == "__main__":
    main()
