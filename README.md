# Deffish

Deffish is a browser chess app with a locally bundled, rule-based engine. Its
search and evaluation run on the user's device in Web Workers; the app makes
no chess-engine API calls.

## Browser app

GitHub Pages publishes `docs/` from `main`. **Play** mode is a game against
Deffish at a chosen skill, with an optional evaluation bar and player-drawn
arrows. **Analysis** mode always uses maximum engine skill and shows the five
top lines. Start from the standard position, load a FEN, or set up a board
with custom pieces, turn, and castling rights; then play moves for either side
to continue the analysis. Analysis depth can be set from 12–45 ply and time
from 3–20 seconds; search stops at whichever limit is reached first. Scores
and the evaluation bar use White's perspective. Engine source and required
license notices are bundled in the repository.

`chess.js` is also bundled locally under `docs/vendor/`; the app does not load
runtime scripts, fonts, or model weights from a CDN.

Opening names are matched offline from the bundled
[Lichess chess-openings database](https://github.com/lichess-org/chess-openings)
in `docs/openings.tsv`. The data is released under CC0; see
`docs/openings-COPYING.txt`.

## Python learning prototype

`chess_engine_prototype/` is a separate, deliberately small handcrafted
Python search prototype. It is not the browser engine or a 2000-Elo claim.
Install `requirements.txt`, then run `python main.py test` or
`python main.py play`. Neural-network training, checkpoints, and unused
prototype assets were removed.
