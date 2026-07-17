# Drawdle backend

A tiny API that hands out the daily drawing prompt and hosts your friend
group's shared gallery — everyone gets the same word each day (deterministic
hash of the date string, no database needed), and once you've drawn today
you can see everyone else's finished drawings too.

## Endpoints

**Word of the day**
- `GET /api/word?date=YYYY-MM-DD` — public. Returns `{"date": "...", "word": "..."}`.
- `GET /api/words` — admin. Lists the full word pool.
- `POST /api/words` — admin. Body `{"word": "narwhal"}` adds a prompt.
- `DELETE /api/words` — admin. Body `{"word": "narwhal"}` removes a prompt.

**Gallery**
- `GET /api/drawings?date=YYYY-MM-DD` — party. Returns
  `{"date": "...", "drawings": [{"player": "Alice", "image": "<base64 PNG>"}]}`.
- `POST /api/drawings` — party. Body `{"date": "...", "player": "Alice", "image": "<base64 PNG>"}`.
  Resubmitting under the same name overwrites that day's entry.
- `DELETE /api/drawings` — party. Body `{"date": "...", "player": "Alice"}`.
  Removes that player's entry for the day (used by the in-game Delete
  Drawing button).

Admin routes require an `X-Admin-Key` header matching the `ADMIN_KEY`
environment variable. Gallery routes require an `X-Party-Key` header
matching `PARTY_KEY` — but only if you've set `PARTY_KEY` at all. Leaving it
unset disables that check, which is convenient locally but means anyone
with your deployed URL could post into or read your gallery, so **set
`PARTY_KEY` before deploying anywhere public**.

## Run locally

```bash
cd backend
npm install
ADMIN_KEY=some-secret PARTY_KEY=your-party-secret PORT=3000 npm start
```

Test it:

```bash
curl "http://localhost:3000/api/word?date=2026-07-14"
curl -X POST -H "Content-Type: application/json" -H "X-Admin-Key: some-secret" \
     -d '{"word":"narwhal"}' "http://localhost:3000/api/words"
curl -X POST -H "Content-Type: application/json" -H "X-Party-Key: your-party-secret" \
     -d '{"date":"2026-07-14","player":"Alice","image":"<base64 png>"}' \
     "http://localhost:3000/api/drawings"
```

## Deploy (pick one, all have free tiers)

**Render**
1. Push this `backend/` folder to a GitHub repo (or the whole project — Render
   lets you set a root directory).
2. New → Web Service → connect the repo → set root directory to `backend`.
3. Build command: `npm install`. Start command: `npm start`.
4. Add environment variables `ADMIN_KEY` and `PARTY_KEY` with real secrets.
5. Deploy. You'll get a URL like `https://drawdle-api.onrender.com`.

**Railway / Fly.io**
Same idea — point it at `backend/`, set `ADMIN_KEY` and `PARTY_KEY`, deploy.
Both auto-detect Node from `package.json`.

**Your own VPS**
`npm install --omit=dev && ADMIN_KEY=... PARTY_KEY=... pm2 start server.js --name drawdle-api`
(or any process manager / systemd unit you like), then put it behind Caddy or
nginx for HTTPS.

### A note on the gallery and persistent storage

Drawings are saved as plain PNG files under `backend/drawings/<date>/`, next
to a small `index.json`. That's fine anywhere with a real persistent disk
(a VPS, or Railway's volumes), but **most free-tier platforms wipe local
disk on every redeploy or restart** (Render's free tier especially). For a
casual "couple of friends" gallery that's usually a non-issue — worst case,
a redeploy clears old drawings and everyone just starts fresh — but if you
want it to actually persist long-term, either pay for a persistent disk
add-on, use a platform with real volumes, or ask me to swap the storage
layer for something like S3/R2 later.

## Wire it up to the game

Once deployed, open `scripts/word_service.gd` in Godot and set:

```gdscript
@export var base_url: String = "https://your-deployed-url.example.com"
@export var party_key: String = "your-party-secret"
```

If this is ever left unset or unreachable, the game silently falls back to a
small local word list (still date-deterministic) so it's never fully broken —
you'll just see "(offline mode)" next to the word in-game, and the gallery
button will explain it can't reach a backend if you try to open it.

## Adding new prompts later

You never need to touch the game or redeploy the whole thing to add words —
just call the admin endpoint:

```bash
curl -X POST -H "Content-Type: application/json" -H "X-Admin-Key: your-key" \
     -d '{"word":"pretzel"}' "https://your-deployed-url.example.com/api/words"
```

Keep prompts to single, clearly drawable nouns/short phrases — abstract words
("justice", "nostalgia") make for a much harder, less fun round.
