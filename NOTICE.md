Chess Coach by Codeda.
Includes Stockfish.js (Nathan Rugg), a WebAssembly build of Stockfish, GPL-3.0. Source: https://github.com/nmrugg/stockfish.js
Includes chess.js (Jeff Hlywa), BSD-2-Clause. See www/vendor/chess.js.LICENSE.
Includes OpenCV.js (@techstark/opencv-js), Apache-2.0.
The piece reader (www/model/pieces.js) is a small neural network trained on synthetic boards drawn from these openly licensed piece sets from Lichess (https://github.com/lichess-org/lila, public/piece): cburnett (Colin M.L. Burnett, GPLv2+), merida (Armando Hernandez Marroquin, GPLv2+), chessnut (LexLuengas on GitHub, Apache-2.0), letter and pirouetti and pixel (AGPLv3+), shapes (CC BY-SA 4.0), rhosgfx (CC0), kiwen-suwi and firi and totoy and papercut (CC BY 4.0), mpchess (GPLv3), fantasy and spatial and celtic (Maurizio Monge, MIT). Other piece sets, including non-commercial ones, were used only to test it on styles it had never seen, never to train it.

## Recognition training data from real screenshots
The reading network was also fine-tuned on boards drawn in the style of one popular chess app, using piece images cut out of five screenshots of it. Those cut-out images are used only to train and are not included in this project. Only the resulting numbers (`www/model/pieces.js`) are shipped.
