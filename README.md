# Motion Tracker for Community Boards

A projector screen that keeps a board meeting on track. It shows what's being discussed right now: the main motion, an amendment to it, or an amendment to the amendment, with the proposed changes in red strike-through and green insertions. It also shows a "Where we are" ladder so everyone can see which question comes next.

Built on Robert's Rules of Order. It doesn't count votes; the person running the screen marks each motion adopted, failed, withdrawn and so on.

**Use it:** https://frankiefredericks.github.io/cb-motion-tracker/ (once GitHub Pages is on; see below)

## How to run a meeting

1. Connect the laptop to the projector, set to **extend** displays, not mirror.
2. Open the site and choose your board from the **Community board** drop-down under **Meeting**. All 59 NYC boards are listed.
   - For 31 boards, the members and committees published on nyc.gov are already loaded, so **Moved by**, **Seconded by** and the agenda item are drop-downs right away. Check that the list is current.
   - For other boards, or to correct a list, open **Members & committees for the drop-downs** and paste the names. Your edits are saved on that laptop.
3. Click **Open projector screen**. Drag that window onto the projector and click **Full screen** in its bottom-right corner, or press F11.
4. Keep the control panel on the laptop:
   - **New motion** puts a motion on the floor. For an amendment, enter the words to strike or insert, and the screen shows the motion as it would read.
   - Buttons on the motion card: **Seconded**, **Vote now**, **Adopted**, **Failed**, **Withdraw**, **Edit wording**.
   - **Friendly amendment**: choose **No objection — adopt it** or **Objection — treat as regular amendment**.
   - **↶ Undo** (or Ctrl/Cmd+Z) reverses any mistake.
5. At the end, use **Print record** (you can print to PDF) to keep a copy, then **New meeting**.

To share the screen on Zoom, share the projector window.

## Good to know

- **Everything stays on the laptop.** Motions are saved in the browser, so a refresh or a crash loses nothing. Clearing browser data erases them, and nothing is sent anywhere.
- **Use one laptop, one browser.** The projector window must be opened from the same browser on the same computer as the control panel.
- **Any board can use it.** Each laptop keeps its own meeting, and no accounts are needed.
- **Not the official minutes.** The printed record is a running log only.
- **Unofficial.** Colors follow the City's black, white and blue palette, but this tool is not affiliated with the City of New York and does not use City logos.

## If the screen doesn't show the motion

The projector screen reads the meeting from the browser it runs in. It does not receive anything over the internet.
- Open the control panel and the screen **on the same laptop, in the same browser** (not a private window). Use the **Open projector screen** button, then drag that window to the projector.
- Opening the site separately on the room's computer, a phone, or a different browser shows an empty screen with a red "Not connected" note.
- The top bar of the control panel shows **● Screen connected** when it is working.
- If you opened the files from your computer rather than the website, use Chrome or Edge. Firefox and Safari keep each local file separate.

## Turn on GitHub Pages (one time)

1. Repo **Settings → General → Danger Zone → Change visibility → Public**.
2. **Settings → Pages → Build and deployment → Source: Deploy from a branch → Branch: `main`, folder `/ (root)` → Save**.
3. After a minute or two the site is live at `https://frankiefredericks.github.io/cb-motion-tracker/`.

You can also download the repo and open `index.html` in Chrome or Edge; no internet needed.

## The fuller version

The `full-server` branch has a version with logins, a live view on audience phones, roll-call votes, quorum tracking, password reset and Zoom attendance. It needs a paid host to run.

## Files

```
index.html     Control panel (laptop)
display.html   Projector screen
js/boards.js   The 59 NYC community boards and typical committees
js/rosters.js  Member/committee lists read from nyc.gov (refresh: scripts/fetch-rosters.sh)
js/rules.js    Motion types and order of precedence (Robert's Rules), amendment wording and change highlighting
js/store.js    Meeting state: saved in the browser, synced between the two windows, undo
js/app.js      Control panel logic
js/display.js  Projector logic
```
