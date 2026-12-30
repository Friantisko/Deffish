"""Small convolutional value network for the first learning milestone."""
from __future__ import annotations

import torch
from torch import nn

from encoder import INPUT_CHANNELS


class ResidualBlock(nn.Module):
    def __init__(self, channels: int = 32) -> None:
        super().__init__()
        self.conv1 = nn.Conv2d(channels, channels, kernel_size=3, padding=1, bias=False)
        self.norm1 = nn.GroupNorm(4, channels)
        self.conv2 = nn.Conv2d(channels, channels, kernel_size=3, padding=1, bias=False)
        self.norm2 = nn.GroupNorm(4, channels)
        self.activation = nn.ReLU(inplace=True)

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        residual = x
        x = self.activation(self.norm1(self.conv1(x)))
        x = self.norm2(self.conv2(x))
        return self.activation(x + residual)


class ValueNetwork(nn.Module):
    """Predict expected game outcome from the side-to-move perspective."""

    def __init__(self, channels: int = 32, residual_blocks: int = 3) -> None:
        super().__init__()
        if channels % 4 != 0:
            raise ValueError("channels must be divisible by 4 for GroupNorm.")
        self.stem = nn.Sequential(
            nn.Conv2d(INPUT_CHANNELS, channels, kernel_size=3, padding=1, bias=False),
            nn.GroupNorm(4, channels),
            nn.ReLU(inplace=True),
        )
        self.blocks = nn.Sequential(*(ResidualBlock(channels) for _ in range(residual_blocks)))
        self.head = nn.Sequential(
            nn.AdaptiveAvgPool2d((1, 1)),
            nn.Flatten(),
            nn.Linear(channels, 64),
            nn.ReLU(inplace=True),
            nn.Dropout(p=0.10),
            nn.Linear(64, 1),
            nn.Tanh(),
        )

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        if x.ndim != 4 or x.shape[1:] != (INPUT_CHANNELS, 8, 8):
            raise ValueError(f"Expected input shape (batch, {INPUT_CHANNELS}, 8, 8), got {tuple(x.shape)}")
        return self.head(self.blocks(self.stem(x))).squeeze(-1)
