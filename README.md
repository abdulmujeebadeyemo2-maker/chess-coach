# Chess Coach (Codeda)

A chess board with Stockfish built in. It shows the best move, the evaluation, the next-best moves and a plain-language reason.
It can also read a real board from the camera, or a board on a screen, and it has an Android floating bubble.
Every launch: Codeda logo loading screen, then a warning page (do not use in a live game), then the app.

## Run it on your PC
The engine runs in a web worker, so open it through a small web server (double-clicking index.html will not work):

    cd chess-coach/www
    python -m http.server 8080

Open http://localhost:8080 in Chrome or Edge.

## Scan a board (camera, screen share or photo)
Press **Scan**. There is nothing to teach: a small neural network reads the pieces.
1. Take a photo, share your screen, or pick a screenshot.
2. It finds the board (green outline) and reads it straight away. Squares it is unsure about have an amber edge. Tap any square to fix it, pick who moves, and press Analyse.
3. Every correction is remembered: next time a square looks the same, your answer wins.
4. If it cannot find the board, tap the 4 corners yourself (top-left, top-right, bottom-right, bottom-left).

How it works: the board finder looks for eight equal columns and rows (edges that fall exactly on the grid lines, and no grid outside). The reader is a small convolutional network (about 90,000 numbers, runs in plain JavaScript, `www/js/recognise.js`) trained on synthetic boards: many piece sets, board colours, blur, noise, glare, highlighted squares, coordinates and move dots. After reading, the rules of chess clean up the result: exactly one king each, no pawns on the first or last row, at most 8 pawns a side.

Tested here on screenshots of this app's own board, flat and tilted in perspective, from White's and Black's side. Not yet tested on real photos with your own board and lighting, so expect to correct a few squares at first.

## Android app (Capacitor) and the floating bubble
GitHub builds the APK for you, the same way as Philocode:
1. Put this folder in a new private GitHub repo and push.
2. Actions tab > "Build Android app" (about 5 to 10 minutes). Download **ChessCoach-APK**, unzip, install `ChessCoach-debug.apk`.
3. Open the app > Floating bubble card > **Start bubble**. Allow "Display over other apps" (come back and tap Start again), then allow screen capture.
4. In any chess app, tap the bubble > **Mark board and read**. Your screen appears with four handles: drag each onto a corner of the board (a magnifier shows the exact spot, and a grid of 8x8 squares shows if it lines up), then tap **Read this board**. The corners are saved, so next time **Read same spot** reads straight away. The best move appears in a card beside the bubble (a first answer at depth 10, then refined to your depth setting) and a green arrow is drawn over the screen for about 12 seconds. On the same screen, choose **Auto, White or Black**: which side to give the best move for. Auto means the player at the bottom of the screen. Other menu items: **Use camera**, **Open app**, **Stop bubble**.
6. If the background reading fails, it opens Chess Coach with the picture so you can fix the squares.

The bubble code (`android-native/java`) could not be compiled where it was written. If the GitHub build fails, open the failed run, copy the red error lines and send them to Claude.

## How the "why" works
Stockfish gives the best line and a score. `www/js/explain.js` replays the line with chess.js and only writes reasons it can verify in the position: checks, mates, captures, escaping danger, castling, threats, material at the end of the line, a few opening ideas. When it finds nothing simple to say, it says so.

## Next
1. Review your own games (import PGN from chess.com or Lichess, find your biggest mistakes)
2. Better camera reading from your real photos

## Licences
Stockfish.js is GPL-3.0 (www/vendor/Copying.txt), chess.js is BSD-2-Clause, OpenCV.js is Apache-2.0. If you publish this app, publish its source under GPL-3.0 too.

## Fixing a wrong read and sending corrections
- On the bubble's answer card, the little board shows what the reader understood (uncertain squares in amber). Tap the card: the app opens on that same screenshot, using the corners you marked and the side you chose, so you can tap a wrong square and pick the right piece.
- Every board you confirm in Scan is kept on the phone (a cropped picture and the right answer, last 80 boards). The app also remembers each corrected square and uses it the next time it sees something similar.
- Settings > **Help the reader learn** > **Share my corrections** sends a single file (`chess-coach-corrections.json`) through the phone's share sheet. Nothing leaves the phone until you press it. In a browser it downloads the file instead.
- The Android build now includes two small Capacitor plugins (`@capacitor/share`, `@capacitor/filesystem`) for that button. They install automatically with `npm install`.

## How the reader gets help (no extra effort from you)
- **Last position.** The app remembers the last position it gave advice for. The next picture of the same game must be that position plus one or two moves, so doubtful squares are settled by the game itself. If the picture is too far from that (a new game), it is ignored.
- **One-tap questions.** When squares are doubtful, the card asks about at most two of them, with a picture of the square and its two likeliest answers. It only asks when the other answer would change the best move. If the read board is an impossible position, it asks about the squares that would fix it.
- **Looks right / Fix a square.** Under every answer. "Looks right" saves the whole board as correct training data in one tap; "Fix a square" opens the fix screen.
- Everything is kept on the phone. Settings > Help the reader learn > Share my corrections sends it (app scans and bubble answers together). Bubble boards carry `grid` (what the board is now), `verified` (squares known to be right), `read` (the first reading), `snapped` and `asked`.
