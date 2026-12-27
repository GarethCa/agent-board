---
status: accepted
---
# Notification channels that leave this Mac: who may add one, where it may send, and what it may say

Until now a notification went no further than a banner on this Mac (ADR-0040). A channel such as ntfy sends it over the
network, to a server the user names, with a token. That gives the daemon three things to guard: a secret, a request to
an address somebody typed, and words about the user's work that leave the machine. ntfy is the first such channel. Each
later kind adds a section here.

## Decision

### Who may add or change one

- **Only the app's own windows.** `notices.addChannel`, `notices.updateChannel`, `notices.removeChannel` and
  `notices.test` are refused to a connection that showed an agent's board token, and to every paired device. No CLI
  command or tool calls them.
- **That is a guard, not a sandbox.** An agent runs as the user. One set on it could open the daemon's socket without
  its token and call what the app calls, as ADR-0010 says of the board. So nothing here claims to stop that.
- **The user is told instead.** Each channel added or changed raises a banner on this Mac that names it and its server.
  It shows whatever the routes and quiet hours say, with banners off, and while the app is in front.
- **The app works that out for itself.** The daemon can't tell the app from another program on its socket, so a banner it
  handed out could be taken by whoever asked first. Instead the app keeps a record of the channels it has told the user
  of (`told-channels.json` in the data dir). It compares it with what the daemon lists each time it connects and at each
  change. A channel goes in the record only once the system has shown its banner. With no record, or one that can't be
  read, every channel is told of again.
- **The record holds no secret**: each channel's id, server and tick, and a random revision the daemon replaces at every
  change. By the revision a new topic or token shows too, without saying what it is.
- **This raises the bar and is no more than that.** A program running as the user can still edit the app's record or the
  daemon's database, or add a channel and remove it again while the app is closed. The banner comes after the fact, so
  it doesn't stop what a channel sent before the app opened. macOS shows none while notifications are off for the app.
  One that a Focus silences counts as shown, and is in Notification Centre.
- **A test says fixed words.** Nothing in these methods takes a message, so they don't send words of the caller's
  choosing.

### Where the secrets live

- **In the keychain, one item per channel** (`notice-<channel id>-<revision>`), at most 2,048 bytes. Where a system has no
  keychain, a file only the user can read, in `<data dir>/notice-secrets/`, as ADR-0028 does. The database keeps a
  channel's kind, name, server, tick and revision, and whether a token is saved.
- **A change writes a new item, never over the old one.** The database then names the new revision, and the old item is
  deleted after that. A change that fails or is cut short leaves the channel sending as it did.
- **The daemon refuses agents; the keychain does not.** An item written with macOS's `security` tool can normally be read
  back with it by any program of the same user, so an agent with a shell could probably read the token. This was not
  tried. The app's other keychain items are the same.
- **ntfy's topic is a secret too**, as whoever knows it can read what is sent. It is with the token, and is given back
  only in `notices.get`'s answer, for the user to subscribe a phone to. The token is never given back.
- **The address is in the item with them.** A send goes ahead only if the item and the database name the same server, so
  a changed database can't point the token elsewhere. Changing the server asks for the topic and the token again.
- **A keychain that doesn't answer isn't a refusal.** The channel says it is trying again, and does. One that answers
  that it has no item stops the channel until the user gives the details again.
- **No error repeats what it was given.** What was typed, what the keychain said and what a server answered are never in
  an answer, an event or the log: a send reports a code from a fixed list. One shared test fails every step with marked
  secrets and searches all of these and the whole data dir for them, as they are and in base64. Every kind runs it.

### Where it may send

- **`https` only**, with no name or password in the address. The name is resolved, every address it gives is checked,
  and the request is made to one that was checked, so a name can't change its answer in between. The next address is
  tried only when the one before refused a connection or took none within a second, so a request that may have arrived
  isn't made again at once.
- **Never this Mac, a link-local address or a cloud's metadata service**, however they are written. This Mac's own
  addresses on its networks count as this Mac.
- **Another private address only with "This is on my own network" ticked** for that channel. It allows that one host,
  and plain `http` to it, only while it is at a private address. The tick is dropped when the host changes. A computer at
  home often gives a link-local IPv6 address beside the one to use: with the tick that one is left out and the rest are
  checked. Any other address that isn't allowed still refuses them all.
- **A redirect is refused, never followed**, so the token reaches no second host.
- **A name that resolves to an address not allowed is tried again**, not stopped: a hotel's or a VPN's name server can
  answer so for an hour. Nothing is sent meanwhile. An address written out that isn't allowed is refused as it is typed.
- **Each send is given up after ten seconds**, and each channel has a queue of its own, so a server that hangs holds up
  no other channel and nothing on the board. A wait the server asks for, up to an hour, holds that channel's whole queue.
- **A notification has one id however often it is sent**, a hash that says nothing of it. A slow server may have shown it
  before the time was up; by the id, ntfy shows the second in place of the first.

### What leaves this Mac

- **One line of at most 200 characters, and a title**: the agent's name, its board if it isn't the one shown, and what
  it asks or says it finished. For a permission prompt the tool's name only, never its command or file.
- That line is the agent's own words, so it can say anything the agent would write in Needs you.

### A channel that stops

- **The user is told once**, through each channel still in use, with the reason in our words. It is told again only once
  the channel has sent something since, or was changed; a restart is neither. It waits for quiet hours to end, and is
  dropped if the channel is put right first.

### A webhook

A webhook posts to an address the user pasted, as Slack or Discord takes it, or as plain JSON for anything else. All of
the above holds for it, and:

- **The whole address is the secret, its host too.** Slack's and Discord's hold the right to post in their path, and
  another service's host can say as much. So it is only in the keychain and in the request. The database has the format
  and the own-network tick. The channel's row, the banner that tells of a change and every message use the channel's name
  or "Slack", never the address. It is not given back, only replaced.
- **The own-network tick goes with the address's host**, as ntfy's does. A new address at another host needs it again.
- **An agent's text should make no link and no mention.** For Slack `&`, `<` and `>` are escaped, which its links and
  mentions need. For Discord every character of its Markdown is escaped and `allowed_mentions` allows none. In both, a
  space of no width goes into `://`, after `mailto:`, and after a dot with a letter or digit behind it, as either may make
  a link by itself of `example.com/x`, an IP address, or a file's name such as `README.md`. A name or version copied from
  there has that space in it. None of this has been tried against the real Slack or Discord: we post to neither.
- **The plain JSON is a promise**, written up in [Take agent-board's notifications as JSON](../webhook-json.md):
  a field may be added, never changed or taken away. Its text is not escaped, as only the receiver knows for what.
- **It alone carries one thing more**: the address of a pull request that merged, for a script to act on. Slack and
  Discord are not sent it.
- **An address that is gone stops the channel.** A `404` or `410` reads as "Slack says it is gone", and the user pastes a
  new one.

## Consequences

- A channel can't send to a server on this Mac, such as an ntfy in a local container. It can to one on the home network.
- The own-network tick goes with the host, not the network, so a plain `http` channel sends its token readable on any
  network where that address answers.
- Removing or changing a channel works even if the keychain won't delete its old secret. That is then left there, and the
  log says so without saying what it was. A daemon killed during a change can leave one too, the new or the old, that
  nothing uses.
- A channel added and removed while the app was closed is not told of. With the app open, it is.
- Whether a token is saved, and which server an ntfy channel uses, is in the database in plain text.
- A webhook has no signature, so a receiver can't tell our request from another's that has the address.
- The user can't look up which address a webhook has, only replace it.
