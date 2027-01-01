# Deffish

Deffish is a browser chess app backed by a locally bundled Stockfish 10
classical engine. Its search and evaluation run on the user's device in Web
Workers; the app makes no chess-engine API calls and ships no neural model.

## Browser app

GitHub Pages publishes `docs/` from `main`. The UI supports click/drag moves,
both player colors, undo, FEN positions, position evaluation, and best-move
analysis. The engine is the vendored Stockfish 10.0.2 UCI/WASM build with its
classical evaluator (NNUE disabled). Configure a maximum depth of 8, 10, or 12
and 5, 10, or 15 seconds of search time. UCI iteration updates provide live
depth, node count, score, and principal variation. The full corresponding
Stockfish source, pinned upstream revision, and GPL v3 are under
[`docs/stockfish/`](docs/stockfish/).

`chess.js` is also bundled locally under `docs/vendor/`; the app does not load
runtime scripts, fonts, or model weights from a CDN.

## Python learning prototype

`chess_engine_prototype/` is a separate, deliberately small handcrafted
Python search prototype. It is not the browser engine or a 2000-Elo claim.
Install `requirements.txt`, then run `python main.py test` or
`python main.py play`. Neural-network training, checkpoints, and unused
prototype assets were removed.
