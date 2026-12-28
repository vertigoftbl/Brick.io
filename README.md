# Brick.io
`index.html` is the whole game client. `server.js` is the authoritative server (movement, collecting, growth, eating, matchmaking, unique names).

## Run locally
Install Node 18+, then `npm install` and `npm start`. Open http://localhost:3000 in two tabs with different names.

## Put it online (easiest)
1. Upload these files to a GitHub repository.
2. On render.com create a **Web Service** from it. Build: `npm install`. Start: `npm start`.
3. Share the URL Render gives you. The same server serves the game.

## GitHub Pages instead
Pages cannot run `server.js`. Host the server as above, set `const SERVER='https://your-server-url'` in `index.html`, then enable Pages. Set `ORIGIN` to your Pages origin (no path).

## Settings
See `.env.example`. Run one server process only: names and matchmaking are held in memory.
