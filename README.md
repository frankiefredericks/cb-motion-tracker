# Community Board Motion Tracker

A live Robert's Rules motion tracker for NYC community boards. It has three parts:

- **Big-screen display** (`/b/<board>/live`): shows the question before the board, amendments as tracked changes, the stack of pending motions, vote results, and quorum. It updates live, works on a projector or TV, and also works on phones in the audience.
- **Parliamentarian console** (`/admin/meetings/<id>`): requires a login. Use it to put motions on the floor, take seconds, amend, run friendly amendments, call votes (hand count or roll call), announce results, edit wording, and undo.
- **Public record** (`/b/<board>/meetings/<id>`): a running record of every motion with its outcome, vote counts and roll-call names. You can print it.

Any board can sign up at `/signup` and gets its own isolated account, web address, roster and logins.

## Run it locally

Requires Node.js 22.5 or newer. There are no npm dependencies; it uses Node's built-in SQLite.

```bash
npm start
```

Open http://localhost:3000, click **Create a board account**, and you are the board admin.

Run the tests:

```bash
npm test
```

## Deploy

The app is a single Node process with a SQLite file. Any host with a **persistent disk** works:

- **Render / Railway / Fly.io**: deploy the repo, attach a volume, and set `DATA_DIR` to the volume path.
- **Docker**: `docker build -t cbm . && docker run -p 3000:3000 -v cbm-data:/data cbm`

Environment variables:

| Variable | Purpose |
|---|---|
| `PORT` | HTTP port (default 3000) |
| `DATA_DIR` | Where `app.db` is stored. **Must be persistent** or you lose all data on redeploy |
| `NODE_ENV=production` | Marks cookies `Secure`. Requires HTTPS |
| `PLATFORM_ADMIN_EMAILS` | Comma-separated emails that can verify board accounts at `/platform` |

Serve it over HTTPS in production, which every host above provides. Back up `app.db` regularly.

## How it models Robert's Rules (RONR 12th ed.)

- **Precedence**: subsidiary and privileged motions are ranked. The console warns when a motion is out of order, and the chair can override.
- **Amendments**: primary and secondary only; third-degree amendments are blocked. Only one amendment per level can be pending at a time. Each amendment stores the full resulting text, so the display can show exact tracked changes.
- **Friendly amendments**: RONR has no special "friendly" status. The chair asks for objections. With none, the amendment is adopted by unanimous consent. If anyone objects, it becomes a regular amendment that needs a second and a vote. The app enforces exactly this.
- **Adoption effects**: an adopted amendment rewrites the motion it amends. Previous Question sends its motion to a vote. Table, Postpone, Refer and Postpone Indefinitely carry the main motion and its pending amendments with them. Take from the Table and Reconsider bring a motion back. Adjourn ends the meeting.
- **Vote thresholds**: majority, two-thirds, majority of the entire membership, or unanimous. The parliamentarian can override the threshold per motion.
- **Vote basis** is a board setting:
  - votes cast (the RONR default; abstentions don't count)
  - members present
  - appointed members

  **Set this to match your bylaws.**

## Security notes

- Passwords are hashed with scrypt. Sessions use HttpOnly SameSite cookies.
- Write requests require a custom header, which blocks CSRF.
- Logins are rate-limited.
- Every admin query is scoped to the signed-in user's board. Tests check that one board cannot read or change another board's data.
- New boards show as **unverified** until a platform admin verifies them. This stops anyone from posing as a real board.
- There is no self-service password reset by email yet. A board admin can remove a login and add it again.

## Project layout

```
server.js            HTTP server, API, auth, SQLite schema, motion state machine
public/js/rules.js   Motion types, precedence, thresholds, vote math, word diff (shared with browser)
public/js/display.js Big-screen display
public/js/console.js Parliamentarian console
public/js/admin.js   Board dashboard (meetings, roster, logins, settings)
public/js/pages.js   Landing, signup, login, board page, meeting record
test/flow.test.js    End-to-end API test of a full meeting
```
