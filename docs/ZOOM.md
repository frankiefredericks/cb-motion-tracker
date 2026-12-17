# Zoom integration

The tracker works with Zoom in three ways:

1. **Join link on public pages.** Add the Zoom link to a meeting (under *Meeting details & Zoom* in the console, or when you create the meeting). The public board page and the meeting record then show a **Join on Zoom** button, and the big-screen display shows the meeting ID.
2. **Show the display on Zoom.** Open the live display (`/b/<board>/live`) in a browser window and use Zoom's *Share Screen* on that window. The display is built for 16:9 and scales to any size. Use the *Light/Dark* button if the stream looks washed out.
3. **Automatic remote attendance.** When a board member joins the Zoom meeting they are marked **present (remote)**. When they leave, that mark is removed. Members of the public on Zoom are listed but never counted. This part needs the one-time setup below.

## Quorum and remote members

By default, remote members do **not** count toward quorum. NY Public Officers Law §103-a lets members take part by video only in "extraordinary circumstances". It requires a quorum to be physically present where the public can attend, and the board must first adopt a resolution. Remote members can still be recorded as present and can still vote in a roll call.

If your board's resolution says otherwise, turn on **Board settings → Members attending remotely count toward quorum**. Confirm this with your Borough President's office or counsel first.

## One-time setup (about 15 minutes, done by whoever administers the board's Zoom account)

You need admin access to the Zoom account that **hosts** the board's meetings. Zoom only sends events for meetings in the account where the app lives.

1. Go to the [Zoom App Marketplace](https://marketplace.zoom.us/) and sign in. Choose **Develop → Build App**.
2. Create a **General App**. Zoom has retired the older "Webhook Only" app type; if your account still offers it, that works too. It can stay private ("account-level"); you do not need to publish it.
3. Open **Features → Access** (the name may differ slightly). Turn on **Event Subscription** and add a subscription:
   - **Event notification endpoint URL:** copy it from the tracker's **Board settings → Zoom attendance → Webhook URL**. It looks like `https://your-site/api/zoom/webhook/queens-cb1`.
   - **Events:** under *Meeting*, tick **Participant/Host joined meeting** and **Participant/Host left meeting**.
4. On the same page, copy the **Secret Token**. Paste it into the tracker's **Board settings → Zoom “Secret Token”** and click **Save settings**.
5. In Zoom, click **Validate** next to the endpoint URL. The tracker answers Zoom's challenge automatically. If validation fails, the token is wrong, or the site is not reachable over HTTPS.
6. Save, and add or activate the app on your account if Zoom asks.

## Each meeting

- Put the meeting's Zoom link (or the 11-digit meeting ID) on the meeting in the tracker. Events from other Zoom meetings are ignored.
- Open the console. Under *Meeting details & Zoom* you will see **On Zoom now**, listing who is connected and which board members were recognized.

## How members are matched

The tracker tries three things, in this order:

1. The member's **email** in the roster matches the Zoom user's email. This only works when the member is signed in to Zoom.
2. The **full name** matches. Extra text such as "(CB1)", "Chair" or "CM" is ignored.
3. The **first and last name** match, but only if exactly one roster member fits.

To make matching reliable, add each member's email to the roster ("Jane Doe | Title | jane@example.org"), and ask members to use their real name on Zoom.

If a match fails, the parliamentarian can still tick the member present and click **Room / Remote** in the attendance list. Anyone the parliamentarian marked present in the room is never changed by Zoom events.

## Security

- Every webhook request is checked against the board's secret token, using Zoom's `x-zm-signature` HMAC. Requests more than 5 minutes old are rejected.
- The secret token is never shown back in the app or on public pages. To replace it, paste a new one. To remove it, enter `-`.
- The webhook only changes attendance. It cannot touch motions or votes.

## Not included (and why)

- **Zoom Apps side panel** (the tracker inside the Zoom window): this needs Zoom's Apps SDK and marketplace review for every account that uses it. Screen-sharing the display covers the same need.
- **Posting results into the Zoom chat:** Zoom's public API does not allow posting into a meeting's in-meeting chat.
