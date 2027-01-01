# Deffish

Deffish is a browser chess app with a locally bundled, rule-based engine. Its
search and evaluation run on the user's device in Web Workers; the app makes
no chess-engine API calls.

## Browser app

GitHub Pages publishes `docs/` from `main`. Play against Deffish or switch to
the analysis board to make moves for both sides, review the top candidate
lines, and play a suggestion. Draw arrows on the board in either mode. Choose
bot skill from 1–20, a depth limit from 12–45 ply, and a time limit from 3–20
seconds; the search stops at whichever limit is reached first. Scores and the
evaluation bar use White's perspective. Engine source and required license
notices are bundled in the repository.

`chess.js` is also bundled locally under `docs/vendor/`; the app does not load
runtime scripts, fonts, or model weights from a CDN.

## Python learning prototype

`chess_engine_prototype/` is a separate, deliberately small handcrafted
Python search prototype. It is not the browser engine or a 2000-Elo claim.
Install `requirements.txt`, then run `python main.py test` or
`python main.py play`. Neural-network training, checkpoints, and unused
prototype assets were removed.
