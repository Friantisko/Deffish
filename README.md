# Deffish

Deffish is an experimental chess engine with classical, neural, and hybrid
evaluators. Play it in the browser, or use the Python command-line prototype.

## Play on GitHub Pages

The website is published from the `docs/` folder on `main`. In
**Settings → Pages → Build and deployment**, select **Deploy from a branch**,
then choose `main` and `/docs`. The site supports click-to-move and
drag-and-drop, playing as either color, move undo, board evaluation,
best-move prediction, and loading custom positions with FEN. The default
**Chess Engine V2** mode loads `docs/models/chess_v2.onnx` in a web worker using
ONNX Runtime Web. It converts the model's bounded output to centipawns, blends
it with material (75% neural, 25% material), then uses depth-configurable
alpha-beta/quiescence search to shortlist moves for neural re-ranking. The
runtime's JavaScript module and WebAssembly are loaded from jsDelivr.
Classical and StrongChessNet modes are also available. StrongChessNet uses the
checked-in `docs/model.json` and `docs/model.bin`, exported from the provided
checkpoint. To regenerate those exports, run
`python export_web_model.py path/to/chess_resnet_eval.pt` from
`chess_engine_prototype/`.
To test a position, paste its FEN into **Test Position**, choose **Load**, and
select **Predict best move**. To play, choose a color and make moves on the
board; Deffish replies automatically.

## Run the Python engine

See [`chess_engine_prototype/README_V04.txt`](chess_engine_prototype/README_V04.txt)
for setup, model modes, and command-line instructions.
