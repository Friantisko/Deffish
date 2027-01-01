# Deffish

Deffish is an experimental, rule-based chess engine. Play it in the browser,
or use the separate Python command-line prototype.

## Play on GitHub Pages

The website is published from the `docs/` folder on `main`. In
**Settings → Pages → Build and deployment**, select **Deploy from a branch**,
then choose `main` and `/docs`. The site supports click-to-move and
drag-and-drop, playing as either color, move undo, board evaluation,
best-move prediction, and loading custom positions with FEN. Its browser
engine uses handcrafted centipawn evaluation and iterative-deepening
negamax/alpha-beta search in a web worker, with quiescence search, a Zobrist
transposition table, move ordering, null-move pruning, and late-move
reductions. Choose a maximum depth of 8, 10, or 12 and a 5, 10, or 15 second
time budget; completed iterations report live depth, nodes, and evaluation.
The requested maximum depth is a ceiling, not a guarantee that the engine
will reach it within the selected time.

To test a position, paste its FEN into **Test Position**, choose **Load**, and
select **Predict best move**. To play, choose a color and make moves on the
board; Deffish replies automatically.

## Run the Python engine

See [`chess_engine_prototype/README_V04.txt`](chess_engine_prototype/README_V04.txt)
for setup and command-line instructions for the separate Python prototype.
