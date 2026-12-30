"""Export the trained value network for the static browser app."""
from __future__ import annotations

import json
from pathlib import Path

import torch

from network import ValueNetwork


def tensor_values(tensor: torch.Tensor) -> list[float]:
    return tensor.detach().cpu().contiguous().view(-1).tolist()


def export_linear(layer: torch.nn.Linear) -> dict[str, list[float]]:
    return {
        "weight": tensor_values(layer.weight),
        "bias": tensor_values(layer.bias),
    }


def export_conv_norm(conv: torch.nn.Conv2d, norm: torch.nn.GroupNorm) -> dict:
    return {
        "conv": {
            "weight": tensor_values(conv.weight),
            "inChannels": conv.in_channels,
            "outChannels": conv.out_channels,
        },
        "norm": {
            "weight": tensor_values(norm.weight),
            "bias": tensor_values(norm.bias),
            "groups": norm.num_groups,
            "epsilon": norm.eps,
        },
    }


def main() -> None:
    root = Path(__file__).resolve().parent
    source = root / "models" / "value_net.pt"
    destination = root.parent / "docs" / "model.json"
    if not source.is_file():
        raise FileNotFoundError(f"Trained model not found: {source}")

    try:
        checkpoint = torch.load(source, map_location="cpu", weights_only=True)
    except TypeError:
        checkpoint = torch.load(source, map_location="cpu")
    if checkpoint.get("architecture") != "ValueNetwork-v1":
        raise ValueError("Unsupported model architecture in checkpoint.")
    if checkpoint.get("encoder_version") != 1:
        raise ValueError("Unsupported model encoder version.")

    model = ValueNetwork(
        channels=int(checkpoint["channels"]),
        residual_blocks=int(checkpoint["blocks"]),
    )
    model.load_state_dict(checkpoint["model_state"])
    model.eval()

    stem_conv, stem_norm, _ = model.stem
    blocks = [
        {
            "first": export_conv_norm(block.conv1, block.norm1),
            "second": export_conv_norm(block.conv2, block.norm2),
        }
        for block in model.blocks
    ]
    exported = {
        "architecture": "ValueNetwork-v1",
        "encoderVersion": 1,
        "channels": int(checkpoint["channels"]),
        "stem": export_conv_norm(stem_conv, stem_norm),
        "blocks": blocks,
        "hidden": export_linear(model.head[2]),
        "output": export_linear(model.head[5]),
    }

    destination.parent.mkdir(parents=True, exist_ok=True)
    destination.write_text(json.dumps(exported, separators=(",", ":")), encoding="utf-8")
    print(f"Exported browser model to {destination}")


if __name__ == "__main__":
    main()
