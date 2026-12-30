CHESS ENGINE PROTOTYPE v0.4 — NEURAL EVALUATION IN SEARCH
========================================================

WHAT CHANGED
------------
- The original hand-written evaluator remains available as the control.
- The trained ValueNetwork-v1 can now score search leaf positions.
- Three evaluator modes are available: classical, neural, and hybrid.
- Neural inference is loaded once per run and uses a bounded FEN cache.
- Added an AI sanity check and a paired-color match runner.
- The neural output is an outcome estimate, NOT centipawns or a calibrated
  win probability. The --nn-scale setting maps it to arbitrary search units.

IMPORTANT: KEEP YOUR EXISTING FILES
-----------------------------------
Extract the ZIP anywhere. Open the extracted chess_engine_prototype folder,
select its files, and copy them into your existing Downloads\chess_engine_prototype
folder. Allow the updated code files to replace the old files. Do NOT delete or
replace these folders:
  data/
  models/
Your positions, prepared datasets, training_summary.json, and value_net.pt
are not included in this ZIP and should remain on your computer.

FIRST: TEST THE TRAINED MODEL
-----------------------------
Double-click test_ai.bat

Or in Command Prompt:
  .venv\Scripts\python.exe main.py test --model models\value_net.pt

This repeats the basic engine tests and checks that the saved neural model
loads and gives the expected sign on the queen-up sanity position for either
side to move.

PLAY USING THE ORIGINAL EVALUATOR
---------------------------------
Double-click play.bat

PLAY USING THE NEURAL NETWORK ONLY
----------------------------------
Double-click play_nn.bat

Equivalent command:
  .venv\Scripts\python.exe main.py play --eval-mode neural --depth 2

PLAY USING A BLEND OF THE ORIGINAL AND NEURAL EVALUATORS
--------------------------------------------------------
Double-click play_hybrid.bat

Equivalent command:
  .venv\Scripts\python.exe main.py play --eval-mode hybrid --nn-weight 0.25 --depth 2

The hybrid weight is the neural share of the blended score. 0.25 means
75% hand-written score and 25% neural score. Both scores use search units;
the network scale is not a centipawn conversion.

RUN A CONTROLLED COMPARISON
---------------------------
Double-click arena.bat

Default comparison: classical evaluator (A) against hybrid evaluator (B),
4 games at depth 1, with each side playing White and Black twice. Randomness
is disabled to make the experiment more repeatable. Results are saved under
matches/ as PGN and CSV files.

To run 8 games at depth 1:
  .venv\Scripts\python.exe arena.py --games 8 --depth 1

To compare neural-only against classical:
  .venv\Scripts\python.exe arena.py --games 4 --depth 1 --a classical --b neural

HOW TO INTERPRET THE MATCH
--------------------------
- This is a preliminary head-to-head sample, not an Elo rating.
- Keep depth, model checkpoint, and all other settings identical between runs.
- Use paired colors; the arena script does this automatically.
- Run more games before drawing conclusions.
- If neural loses, that does not mean training failed. Its targets came from
  50 games of a weak self-play engine, so data quality is still limited.
- The network has only learned a rough relationship between positions and
  outcomes. It has not yet learned expert moves or calibrated chess values.

COMMAND-LINE OPTIONS
--------------------
--eval-mode classical|neural|hybrid
--model models/value_net.pt
--nn-scale 800
--nn-weight 0.25
--device auto|cpu|cuda

The classical mode does not load PyTorch. Neural and hybrid modes need the
AI dependencies previously installed using install_ai.bat.
