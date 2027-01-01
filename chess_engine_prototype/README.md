# Python chess prototype

This folder keeps a small, handcrafted Python evaluator and alpha-beta search
for learning and correctness tests. It is separate from the browser app and is
not the strong playing engine.

## Setup

Install Python 3 and run `setup.bat` on Windows, or install the declared
`python-chess` dependency with pip. Then run:

```text
python main.py test
python main.py play --depth 3
```

The browser app uses the locally bundled Stockfish 10 classical engine in
`../docs/stockfish/`. This Python prototype intentionally does not download or
load models, use a remote engine service, or include neural-network training.
