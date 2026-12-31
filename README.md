# Deffish

Deffish is an experimental chess engine with classical, neural, and hybrid
evaluators. Play it in the browser, or use the Python command-line prototype.

## Play on GitHub Pages

The website is published from the `docs/` folder on `main`. In
**Settings → Pages → Build and deployment**, select **Deploy from a branch**,
then choose `main` and `/docs`. The site supports click-to-move and
drag-and-drop, playing as either color, move undo, board evaluation,
best-move prediction, and loading custom positions with FEN. StrongChessNet
runs locally in a web worker, with neural, hybrid, and classical play modes.
Hybrid mode blends the neural centipawn estimate (80%) with material (20%);
the depth-3 alpha-beta/quiescence search uses MVV-LVA ordering and a classical
search shortlist before the neural model re-ranks candidate moves, keeping the
large network responsive in a browser. The checked-in
`docs/model.json` and `docs/model.bin` are the browser-ready export of the
provided StrongChessNet checkpoint. To regenerate them, run
`python export_web_model.py path/to/chess_resnet_eval.pt` from
`chess_engine_prototype/`.
To test a position, paste its FEN into **Test Position**, choose **Load**, and
select **Predict best move**. To play, choose a color and make moves on the
board; Deffish replies automatically.

## Run the Python engine

See [`chess_engine_prototype/README_V04.txt`](chess_engine_prototype/README_V04.txt)
for setup, model modes, and command-line instructions.
