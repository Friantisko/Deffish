"""Load and run the trained value network as a chess-position evaluator.

The network predicts a side-to-move outcome estimate in [-1, 1]. Search needs
one comparable scalar score, so we map that estimate onto configurable
search units. These units are NOT calibrated centipawns.
"""
from __future__ import annotations

from collections import OrderedDict
from pathlib import Path
from typing import Optional

import chess


class NeuralValueEvaluator:
    def __init__(
        self,
        model_path: str | Path = "models/value_net.pt",
        scale: int = 800,
        device: str = "auto",
        cache_size: int = 20_000,
    ) -> None:
        if scale <= 0:
            raise ValueError("Neural score scale must be a positive integer.")
        if cache_size < 0:
            raise ValueError("cache_size cannot be negative.")

        # Import the optional AI stack only when a neural evaluator is requested.
        import torch
        from encoder import encode_board
        from network import ValueNetwork

        self.torch = torch
        self.encode_board = encode_board
        self.ValueNetwork = ValueNetwork

        self.model_path = Path(model_path)
        if not self.model_path.is_file():
            raise FileNotFoundError(
                f"Model not found: {self.model_path}. Train it first with train_model.bat."
            )

        if device == "auto":
            self.device = self.torch.device("cuda" if self.torch.cuda.is_available() else "cpu")
        elif device == "cuda":
            if not self.torch.cuda.is_available():
                raise RuntimeError("CUDA was requested but PyTorch cannot see a CUDA GPU.")
            self.device = self.torch.device("cuda")
        elif device == "cpu":
            self.device = self.torch.device("cpu")
        else:
            raise ValueError("device must be auto, cpu, or cuda")

        # All entries in this checkpoint are tensors or primitive metadata.
        try:
            checkpoint = self.torch.load(
                self.model_path, map_location=self.device, weights_only=True
            )
        except TypeError:  # Compatibility with older supported PyTorch builds.
            checkpoint = self.torch.load(self.model_path, map_location=self.device)

        if checkpoint.get("architecture") != "ValueNetwork-v1":
            raise ValueError("Unsupported model architecture in checkpoint.")
        if checkpoint.get("encoder_version") != 1:
            raise ValueError("This model requires encoder version 1.")

        self.model = self.ValueNetwork(
            channels=int(checkpoint["channels"]),
            residual_blocks=int(checkpoint["blocks"]),
        )
        self.model.load_state_dict(checkpoint["model_state"])
        self.model.to(self.device)
        self.model.eval()
        self.scale = int(scale)
        self.cache_size = int(cache_size)
        self.cache: OrderedDict[str, int] = OrderedDict()
        self.raw_calls = 0
        self.cache_hits = 0

    def __call__(self, board: chess.Board) -> int:
        """Return a side-to-move score in configurable search units."""
        key = board.fen()
        cached = self.cache.get(key)
        if cached is not None:
            self.cache.move_to_end(key)
            self.cache_hits += 1
            return cached

        features = self.torch.from_numpy(self.encode_board(board)).unsqueeze(0).to(self.device)
        with self.torch.inference_mode():
            value = float(self.model(features).item())

        # The model's output is not centipawns. This is only a scale mapping
        # so alpha-beta can compare positions consistently within this search.
        score = int(round(value * self.scale))
        self.raw_calls += 1

        if self.cache_size:
            self.cache[key] = score
            self.cache.move_to_end(key)
            while len(self.cache) > self.cache_size:
                self.cache.popitem(last=False)
        return score


def make_evaluator(
    mode: str = "classical",
    model_path: str | Path = "models/value_net.pt",
    nn_scale: int = 800,
    nn_weight: float = 0.25,
    device: str = "auto",
):
    """Build a classical, neural-only, or blended static evaluator."""
    from engine import evaluate as classical_evaluate

    if mode == "classical":
        return classical_evaluate

    neural = NeuralValueEvaluator(
        model_path=model_path, scale=nn_scale, device=device
    )
    if mode == "neural":
        return neural
    if mode == "hybrid":
        if not 0.0 <= nn_weight <= 1.0:
            raise ValueError("nn_weight must be between 0 and 1")

        def hybrid_evaluate(board: chess.Board) -> int:
            classic_score = classical_evaluate(board)
            neural_score = neural(board)
            return int(round((1.0 - nn_weight) * classic_score + nn_weight * neural_score))

        # Expose the wrapped evaluator for optional diagnostic reporting.
        hybrid_evaluate.neural_evaluator = neural
        return hybrid_evaluate

    raise ValueError("Evaluation mode must be classical, neural, or hybrid.")
