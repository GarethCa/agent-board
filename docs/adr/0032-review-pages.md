---
status: accepted
---
# Review pages: an agent's review of a pull request, in the page's blocks

An agent that reviews a pull request has only two ways to show what it found: its final message, which the board reads
as a **review doc** only inside a **review round** it started, and its **page** (`set_page`), which is one per agent,
about the agent's own work, and has no place for findings, code or a draft. A reviewer started by hand, or an agent
asked to look over someone else's pull request, has nowhere to put a review the user can read, act on and come back to.

## Decision

- **A separate tool, keyed to the pull request.** `set_review` (`agent-board review`, the RPC method
  `board.setReview`) writes the caller's **review page** of one pull request, named as `owner/repo#n`, its URL, or
  `#n` of one the agent recorded; left out, the one it has. It is stored in `agent_records` as kind `review`, keyed by
  the pull request in lower case, so an agent keeps one per pull request and two agents on the same pull request keep
  one each. It is not a field of the page, and the page is unchanged: a page is about the agent's work, a review page
  about someone's pull request.
- **Only the agent writes its own.** The caller is the agent its token names. Naming another agent is refused; a
  shell tile is refused. Writing again replaces it whole, as a page is.
- **The page's blocks, reused.** A tab's blocks are the page's six, checked by the same code (`blockFor`), and seven
  of a review's own: markdown, findings, code, files, quote, draft and rounds. Every limit has a named constant in
  `protocol.ts`; severities, verdicts, code line signs and draft events are enums. A stored review is read as a page
  is: a field this daemon doesn't know is let go, a block or button it can't read is left out.
- **Rounds are the board's.** Each write keeps what the one before it said (its verdict, round, count of findings by
  severity, and when), up to twenty, and a `rounds` block, written with no fields, is filled from them as it is read.
  Clearing the review page drops them too.
- **Colours are the app's, chosen from words.** A review's own blocks take no tone, and no field anywhere sets a
  colour: the app picks it from the severity, the verdict or the line's sign, so a review always reads the same way and
  an agent cannot dress a minor finding as a blocker.
- **Buttons are names, never commands.** A button is an id, a label, and whether it is the primary one or asks the
  user first. Ids are unique within the review page. It carries no command text; a press reaches the agent as a message
  naming the id, and the agent decides what to do.
- **A press is the user's message, answered by `review_reply`.** `reviewPage.press` (a session, the pull request, the
  button, the finding it sits on, and an optional note of the user's, at most 500 characters) types an `[agent-board]`
  line at the agent naming the button's label, its id, the finding's id, the pull request and the press's own id, and
  asking for `review_reply press:<id>`; never the page's or a finding's words, and the note quoted. It goes the way the
  user's `send` to an agent goes, with nothing of its own: typed between turns, waking a paused agent, kept until a busy
  one's turn ends (that queue outlives a daemon restart), and refused, saying why, for an ended agent or one waiting on
  the user. The chat reads it back as the user's own message, never a board notice. Each press is kept on the review
  page (its state, sent, queued, answered or no answer, when, and the answer), across the agent's rewrites, the newest
  fifty. A turn that ends with a press unanswered marks it no answer, and the user may press it again; while it is sent
  or queued, the same button again is refused. A press is queued while its message still waits, and one typed into a
  turn under way, or kept over a daemon restart, counts from the agent's next turn end, never the one under way. One
  typed at the prompt but never sent is refused, saying why, and marked no answer. The agent answers once (`review_reply`, `agent-board review reply`,
  `board.reviewReply`): a line of at most 200 characters, whether it did it, and a link that must be an
  `https://github.com/` page; only its own press, and not one already answered. The method is `reviewPage.press`, not
  `review.press`, as `review.*` is a review round's.
- **The app never posts to GitHub.** A draft block shows exactly what would be posted (the event, the body, the inline
  comments); posting it is the agent's, or the user's, to do with their own tools.
- **Its own event and method.** Windows hear `reviewPage.updated` (the page, or null once it is dropped) and read
  with `reviewPage.read`. The names `review.updated` and `review.*` were already a review round's, so a review page
  does not share them. Devices are not sent it yet.

## Considered

- **More blocks on the page.** One page per agent cannot hold a review per pull request, and an agent's own progress
  and someone else's pull request are different things to show.
- **Letting the agent set colours or commands.** Rejected: the app's words for severity must mean the same on every
  review, and a button that runs what an agent wrote would be a way round the user's permissions.
