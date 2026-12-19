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
Press **Scan**. Nothing is pre-trained: it learns YOUR board.
1. Teach it once. Take a picture of the **starting position** (set "This picture shows" to the starting position). Teach the camera, screen and photo sources separately.
2. Then scan any position. It finds the board (green outline), reads the squares, and shows them for you to check. Amber squares are the ones it is least sure about. Tap any square to fix it, pick who moves, and press Analyse.
3. If it cannot find the board (for example on a screen with a bar next to the board), tap the 4 corners once while teaching, and tick "The board is in the same place as when I taught it".

Tested here on screenshots of this app's own board, flat and tilted in perspective, from White's and Black's side. Not yet tested on real photos with your own board and lighting, so expect to correct a few squares at first.

## Android app (Capacitor) and the floating bubble
GitHub builds the APK for you, the same way as Philocode:
1. Put this folder in a new private GitHub repo and push.
2. Actions tab > "Build Android app" (about 5 to 10 minutes). Download **ChessCoach-APK**, unzip, install `ChessCoach-debug.apk`.
3. Open the app > Floating bubble card > **Start bubble**. Allow "Display over other apps" (come back and tap Start again), then allow screen capture.
4. Teach it once: in your chess app start a new game, tap the bubble > **Learn this board**. Chess Coach opens with that picture; choose where White is and press Go.
5. After that, in any app, tap the bubble > **Read screen**. It reads the board in the background (no app switch), shows the best move and one reason in a card beside the bubble, and draws a green arrow over the screen for about 12 seconds. It assumes the side at the bottom of the screen is the one to move. Other menu items: **Use camera** (opens the camera scanner), **Open app**, **Stop bubble**.
6. If the background reading fails, it opens Chess Coach with the picture so you can fix the squares.

The bubble code (`android-native/java`) could not be compiled where it was written. If the GitHub build fails, open the failed run, copy the red error lines and send them to Claude.

## How the "why" works
Stockfish gives the best line and a score. `www/js/explain.js` replays the line with chess.js and only writes reasons it can verify in the position: checks, mates, captures, escaping danger, castling, threats, material at the end of the line, a few opening ideas. When it finds nothing simple to say, it says so.

## Next
1. Review your own games (import PGN from chess.com or Lichess, find your biggest mistakes)
2. Better camera reading from your real photos

## Licences
Stockfish.js is GPL-3.0 (www/vendor/Copying.txt), chess.js is BSD-2-Clause, OpenCV.js is Apache-2.0. If you publish this app, publish its source under GPL-3.0 too.
