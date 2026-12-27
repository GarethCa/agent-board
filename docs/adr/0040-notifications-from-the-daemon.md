---
status: accepted
---
# Notifications: the daemon decides what to tell the user, and the app draws the banners

The app used to decide what to notify about. It compared each agent with how it last heard it, and raised a banner for
each new request. So nothing could be told to the user anywhere but on this Mac, by a running app, and nothing was
kept: a banner that could not be shown was gone. Notifications are to go to other places too, and to wait out quiet
hours, and both need something that is always running and remembers.

## Decision

- **The daemon decides, the app draws.** `notices/decide.ts` holds the rules the app had, unchanged: what counts as a
  new request, the Done alert, muted agents and boards, the board's name in the lead. The daemon sends each banner to
  the app as `notice.show`. The app keeps what only it can do: whether it is in front, drawing the banner, its Allow and
  answers, its clicks, and the dock badge.
- **Only a connection that asked is sent banners.** The app asks with `notices.get` and `banners`, each time it
  connects. An app whose daemon is too old to know the call decides for itself, by the same shared rules, and an older
  app on a newer daemon is sent no banners, as it never asks. It does get the `notices.updated` event, as every app
  does, and ignores it. So neither pair shows a banner twice, or none.
- **Notifications have an outbox of their own** (`notice_outbox`, `notice_channels`), beside the `outbox` of ADR-0034.
  That one holds messages to agents: each is typed at a prompt exactly once, checked against a transcript, and waits for
  a session. A notification goes to a person over a channel that can be down, slow or refused, can be dropped by them,
  and is not worth sending once its question is answered. One table for both would share only its name.
- **At least once.** A notification is written down before it is sent, and leaves only once it was. A daemon that stops
  in between sends it again. Its key is made of its channel, its agent, what it is about and when it became news, so a
  flag that goes and comes back is told again. The key is passed on as the notification's id, by which one sent twice can
  be known. What a notification says can hold a secret, as a permission prompt's command can, so it is blanked as it is
  sent and the key alone is kept, for a day. One dropped goes whole, and the backup made
  before a migration holds none.
- **What is asked as the daemon starts is not news.** It was told before, or is on the board as the app opens. That
  holds for a stopped agent's question too, so its resume after a restart tells of nothing old.
- **Stalls and merges are events too, sent nowhere at first**, and no old switch speaks for them. A stall is told of once
  while it lasts, and dropped if it ends before it is sent. An agent's stall flagged to the user is a request already, so
  a channel that gets requests is told of it as one only. A merge is told of once for each pull request, whichever agent
  or path finds it. What was last seen of each pull request and stuck step is kept (`notice_seen`), so a restart tells
  of nothing twice, one that merged while the daemon was down is still told, and one first seen merged is not. Pull
  requests from a stranger's fork are left out. A merge often takes the agent's worktree with it, or the agent is closed,
  so one last seen open that no agent holds any more is asked about by its number, and told of by the agent it was last
  seen with.
- **Each channel has a queue of its own**, oldest first, one send at a time. A failed send is tried again after 5
  seconds, then twice as long each time up to 5 minutes, for ever; a server may ask for up to an hour. A refused one
  stops its channel until the user acts. Channels report why as one of a few reason codes, never as a server's words.
- **Quiet hours hold, they don't drop.** An event is set to go anyway (Needs you, at first) or to wait (the others).
  What waited goes out as they end, each led by the time it happened. A request answered meanwhile is dropped; an agent's
  permission prompts are one request, so with one of several answered it names the next.
- **No banner is kept for a closed app**, as opening it shows what waits. Just after the daemon starts, or the last
  app's connection closes, one is kept up to 30 seconds for an app to connect again. After that a banner held for quiet
  hours goes too.
- **The old switches still count.** With nothing saved, where each event goes is worked out from Notifications and the
  Done banners switch. Changing an event's route writes that event's switch too and leaves the other's, and changing a
  switch by itself puts the banners' routes back to what the switches say, so an older app and Settings agree with the
  daemon. Every app's banners go by these routes, those of an older one that asks for them `always` too.
- **It is the user's alone.** No `notices.*` method is open to an agent's board token or to a paired device.

## Consequences

- A waiting notification keeps the daemon up: one due another try, or held for quiet hours. A channel that was refused
  doesn't, as nothing will be sent until the user acts, nor does a banner once no app is there to draw it.
- The app can no longer raise a banner for something the daemon didn't send. After more than 30 seconds without its link
  to a daemon that stayed up, what was asked meanwhile raises no banner as it reconnects; it is in Needs you.
- The switches can't say "finished work, but not Needs you". The saved route is kept, and an older app shows
  Notifications as off.
- The app keeps a copy of the deciding for older daemons, though not of the rules, which it imports. It can go once no
  supported daemon lacks `notices.get`.
