# Deffish

Deffish is an experimental chess engine with classical, neural, and hybrid
evaluators. Play it in the browser, or use the Python command-line prototype.

## Play on GitHub Pages

The website is published from the `docs/` folder on `main`. In
**Settings → Pages → Build and deployment**, select **Deploy from a branch**,
then choose `main` and `/docs`. The site supports click-to-move and
drag-and-drop, playing as either color, move undo, board evaluation,
best-move prediction, and loading custom positions with FEN. The classical
engine works without a generated model; the neural and hybrid options require
exporting `model.json` with `chess_engine_prototype/export_web_model.py`.

## Run the Python engine

See [`chess_engine_prototype/README_V04.txt`](chess_engine_prototype/README_V04.txt)
for setup, model modes, and command-line instructions.
