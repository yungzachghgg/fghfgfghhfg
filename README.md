# OmeTV Clone

random video chat app with WebRTC + Socket.IO backend.

## deploy to Railway

1. push this repo to GitHub
2. create new Railway project, connect repo
3. add env var: `JWT_SECRET=your-random-string`
4. deploy - Railway auto-detects Node.js
5. copy the deployed URL
6. replace `your-railway-app.up.railway.app` in login.html, signup.html, chat.html with your real URL

## run locally

```bash
npm install
npm start
```

server runs on port 3000 by default.

## api endpoints

- `POST /api/auth/signup` - register
- `POST /api/auth/login` - login
- `GET /api/auth/me` - current user (requires Bearer token)
- `GET /api/online` - online user count
- `POST /api/report` - report a user

## socket events

- `join_queue` - start looking for match
- `matched` - found a partner
- `offer/answer/ice_candidate` - WebRTC signaling
- `chat_message` - send chat msg
- `skip` - next person
- `typing` - typing indicator

## TODO

- [ ] add Postgres instead of in-memory users
- [ ] setup custom TURN server for better WebRTC
- [ ] add moderation queue for reports
- [ ] gender/country matching filters (partially done)
