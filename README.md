# Deffish

Deffish is an experimental chess engine with classical, neural, and hybrid
evaluators. Play it in the browser, or use the Python command-line prototype.

## Play on GitHub Pages

The `Deploy chess website` workflow exports the trained value network for the
browser and publishes the site on pushes to `main`. Enable **Settings →
Pages → Source: GitHub Actions** once, then open the Pages URL shown in the
repository settings. The website supports click-to-move and drag-and-drop,
playing as either color, move undo, board evaluation, and best-move prediction.
The neural model runs locally in the browser; it is not a server-side service.

## Run the Python engine

See [`chess_engine_prototype/README_V04.txt`](chess_engine_prototype/README_V04.txt)
for setup, model modes, and command-line instructions.
