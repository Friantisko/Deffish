CHESS ENGINE PROTOTYPE v0.3 — FIRST NEURAL-NETWORK TRAINING

Everything runs locally and is free. No account, API key, paid service, or cloud GPU is required.

IMPORTANT DATA NOTE
The preparation report correctly excluded 7 artificial move-limit games. The remaining 3,644 positions are a small experimental dataset. Because every self-play game starts from the same initial board, a game-level train/validation split can put identical board inputs in both folds. train.py therefore merges the existing prepared folds, groups identical encoded inputs, averages their outcome labels, and creates a new position-level split with no identical input tensor in both folds.

STEP 1 — INSTALL AI PACKAGES
Double-click install_ai.bat. It uses the existing .venv and installs PyTorch, NumPy, and python-chess. If the install fails, copy the complete error output; do not delete the existing project or data.

STEP 2 — TRAIN
Double-click train_model.bat.
Or run in Command Prompt from this folder:
  .venv\Scripts\python.exe train.py --epochs 30 --batch-size 64 --device auto

STEP 3 — OUTPUTS
  data\training_deduplicated\train_unique.jsonl
  data\training_deduplicated\validation_unique.jsonl
  models\value_net.pt
  models\training_summary.json

STEP 4 — TEST THE MODEL
Double-click evaluate_model.bat. It evaluates the normal starting position.
You can also run:
  .venv\Scripts\python.exe evaluate_model.py --fen "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1"

WHAT THE MODEL LEARNS
The target is the eventual self-play game result from the perspective of the player to move. The output ranges from -1 to +1. It is NOT centipawns and NOT a calibrated win probability. With only a few thousand positions and labels from a weak engine, this is a pipeline prototype, not a strong chess evaluator.

DO NOT CONNECT IT TO THE SEARCH ENGINE YET
First verify the environment, train it, and inspect validation MSE in models\training_summary.json. If the model does not beat the constant-mean baseline, it has not demonstrated useful learning. Even if it does, we need stronger and more diverse data plus head-to-head tests before using it to choose moves.
