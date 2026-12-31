"""Export StrongChessNet's state_dict as compact browser weights."""
from __future__ import annotations

import argparse
import io
import json
import pickle
import struct
import zipfile
from collections import OrderedDict
from pathlib import Path
from typing import Any


class Storage:
    def __init__(self, dtype: str, key: str, count: int) -> None:
        self.dtype = dtype
        self.key = key
        self.count = count


class Tensor:
    def __init__(
        self, storage: Storage, offset: int, shape: tuple[int, ...], stride: tuple[int, ...], *metadata: Any
    ) -> None:
        self.storage = storage
        self.offset = offset
        self.shape = shape
        self.stride = stride


class StateDictUnpickler(pickle.Unpickler):
    """Read only the primitive containers and tensor metadata used by torch.save(state_dict)."""

    def find_class(self, module: str, name: str) -> Any:
        if module == "collections" and name == "OrderedDict":
            return OrderedDict
        if module == "torch" and name in {"FloatStorage", "LongStorage"}:
            return name
        if module == "torch._utils" and name == "_rebuild_tensor_v2":
            return Tensor
        raise pickle.UnpicklingError(f"Unsupported checkpoint object: {module}.{name}")

    def persistent_load(self, token: tuple[Any, ...]) -> Storage:
        kind, dtype, key, _location, count = token
        if kind != "storage" or dtype not in {"FloatStorage", "LongStorage"}:
            raise pickle.UnpicklingError("Unsupported checkpoint storage.")
        return Storage(dtype, key, count)


def expected_shapes() -> dict[str, tuple[int, ...]]:
    shapes = {
        "stem.0.weight": (128, 17, 3, 3),
        "stem.1.weight": (128,),
        "stem.1.bias": (128,),
        "stem.1.running_mean": (128,),
        "stem.1.running_var": (128,),
        "head.0.weight": (32, 128, 1, 1),
        "head.1.weight": (32,),
        "head.1.bias": (32,),
        "head.1.running_mean": (32,),
        "head.1.running_var": (32,),
        "head.4.weight": (256, 2048),
        "head.4.bias": (256,),
        "head.7.weight": (1, 256),
        "head.7.bias": (1,),
    }
    for block in range(6):
        prefix = f"blocks.{block}"
        shapes.update({
            f"{prefix}.conv1.weight": (128, 128, 3, 3),
            f"{prefix}.bn1.weight": (128,),
            f"{prefix}.bn1.bias": (128,),
            f"{prefix}.bn1.running_mean": (128,),
            f"{prefix}.bn1.running_var": (128,),
            f"{prefix}.conv2.weight": (128, 128, 3, 3),
            f"{prefix}.bn2.weight": (128,),
            f"{prefix}.bn2.bias": (128,),
            f"{prefix}.bn2.running_mean": (128,),
            f"{prefix}.bn2.running_var": (128,),
        })
    return shapes


def read_checkpoint(path: Path) -> tuple[zipfile.ZipFile, dict[str, Tensor], str]:
    archive = zipfile.ZipFile(path)
    pickle_name = next((name for name in archive.namelist() if name.endswith("/data.pkl")), None)
    if pickle_name is None:
        archive.close()
        raise ValueError("Expected a PyTorch zip-format state_dict checkpoint.")
    tensors = StateDictUnpickler(io.BytesIO(archive.read(pickle_name))).load()
    if not isinstance(tensors, dict) or not tensors or not all(isinstance(t, Tensor) for t in tensors.values()):
        archive.close()
        raise ValueError("Checkpoint must contain a plain model state_dict.")
    return archive, tensors, pickle_name.rsplit("/", 1)[0]


def export(checkpoint: Path, binary_path: Path, metadata_path: Path) -> None:
    expected = expected_shapes()
    archive, tensors, prefix = read_checkpoint(checkpoint)
    try:
        if set(tensors) - {key for key in tensors if key.endswith(".num_batches_tracked")} != set(expected):
            raise ValueError("Checkpoint keys do not match the StrongChessNet architecture.")
        byte_order = archive.read(f"{prefix}/byteorder").decode("ascii").strip()
        if byte_order not in {"little", "big"}:
            raise ValueError("Checkpoint has an unsupported byte order.")

        binary_path.parent.mkdir(parents=True, exist_ok=True)
        metadata_path.parent.mkdir(parents=True, exist_ok=True)
        metadata: dict[str, Any] = {
            "architecture": "StrongChessNet-v1",
            "inputChannels": 17,
            "channels": 128,
            "blocks": 6,
            "hiddenSize": 256,
            "batchNormEpsilon": 1e-5,
            "tensors": {},
        }
        with binary_path.open("wb") as output:
            for name, shape in expected.items():
                tensor = tensors[name]
                if tensor.shape != shape or tensor.storage.dtype != "FloatStorage":
                    raise ValueError(f"Unexpected tensor shape or type for {name}.")
                if tensor.offset != 0 or tensor.stride != contiguous_stride(shape):
                    raise ValueError(f"Non-contiguous tensor is not supported: {name}.")
                raw = archive.read(f"{prefix}/data/{tensor.storage.key}")
                expected_bytes = tensor.storage.count * 4
                if len(raw) != expected_bytes or tensor.storage.count != product(shape):
                    raise ValueError(f"Invalid tensor storage length for {name}.")
                if byte_order == "big":
                    values = struct.unpack(f">{tensor.storage.count}f", raw)
                    raw = struct.pack(f"<{tensor.storage.count}f", *values)
                offset = output.tell()
                output.write(raw)
                metadata["tensors"][name] = {
                    "offset": offset // 4,
                    "length": tensor.storage.count,
                    "shape": shape,
                }

        metadata_path.write_text(json.dumps(metadata, separators=(",", ":")), encoding="utf-8")
    finally:
        archive.close()


def product(values: tuple[int, ...]) -> int:
    result = 1
    for value in values:
        result *= value
    return result


def contiguous_stride(shape: tuple[int, ...]) -> tuple[int, ...]:
    stride = []
    product_so_far = 1
    for dimension in reversed(shape):
        stride.append(product_so_far)
        product_so_far *= dimension
    return tuple(reversed(stride))


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("checkpoint", type=Path, help="StrongChessNet state_dict .pt file")
    parser.add_argument("--weights", type=Path, default=Path("../docs/model.bin"))
    parser.add_argument("--metadata", type=Path, default=Path("../docs/model.json"))
    args = parser.parse_args()
    export(args.checkpoint, args.weights, args.metadata)
    print(f"Exported browser model: {args.weights} and {args.metadata}")


if __name__ == "__main__":
    main()
