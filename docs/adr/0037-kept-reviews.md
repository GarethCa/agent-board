---
status: accepted
---
# Kept reviews: the daemon keeps every review of a branch, and a push after changes were asked for starts the next round

A reviewer writes its review in its own worktree. Closing the reviewer removed the worktree, and the review went with
it. The next round also had to be started by hand each time: find the old review, find the commit it covered, start a
reviewer and tell it both.

## Decision

- **The daemon keeps each review in its own table**, `kept_reviews`, with the branch, the pull request, the round, the
  commit it covered, the verdict and the whole text. It reads the review as the reviewer's turn ends, and again before
  the reviewer or its worktree is removed.
- **A round is a commit.** Reviews of the same commit are one round, so two reviewers side by side share a number. A
  review that names the commit it covered (`Reviewed commit:`, in full) is kept under that one, else under the commit
  its reviewer was asked to review.
- **A push after changes were asked for starts the next round.** The daemon looks when an agent's harness reports a
  push, and each time it reads the branch's pull request, so a push from outside the board counts too. It compares the
  pull request's own head with the commit covered: a local commit that isn't pushed starts nothing.
- **The same reviewer is woken; a new one starts only if that one is gone, or has stopped and can't be started again for
  its checkout's project config (ADR 0011).** Its tile is left as it is. Either is given the last review as a file
  and the commit it covered. A new one starts in the implementer's huddle, on the same harness, model and effort.
- **Each reviewer has a place on the branch, and the last review in it waits until it is followed up.** Each review
  names the one it follows. A place is settled by an approval in it, never by what another reviewer says or by how many
  rounds have gone by. A review that asked for changes, or a round lost with no review, waits for a push. The code has
  this rule in one function (`notFollowedUp`), and every round is worked out from it. A branch name can be used again,
  so only reviews of the branch's current pull request count, and those added since the last review of an earlier one,
  whatever their rounds. A review of the same commit for a new pull request is kept beside the earlier one, not over it.
- **A reviewer started by hand takes a place only under its name, and only if it started after the reviewer there was
  removed.** Names aren't unique: one of the same name that worked beside it is no replacement, so the daemon notes who
  else was reviewing the branch as a reviewer is removed. Under another name it has a place of its own, as two reviewers
  can't be told from one and its replacement. The place it was meant to take then still waits, and gets a round: one too
  many, never a review missed.
- **A push that answers one review starts the round of each that waits.** With two reviewers, one may ask for changes
  after the push that answers the other. Both are asked for the new commit.
- **One commit starts three new reviewers at most.** A place never expires, so a branch reviewed by many hands could
  start a paid agent for each at one push. Reviewers still there are all woken, and neither they nor ones started by hand
  are counted. Of the places whose reviewer is gone, those whose last turn is longest ago go first; the daemon logs the
  ones left out, and notes on them that this commit is no answer to them, so they wait for the next push, over a restart
  too. A start tried again keeps its place in the three. Which rounds got a new reviewer is kept in memory, so a
  restart starts the commit's count again: a push reported again, another review to answer, or a failed start tried again
  may then start up to three more for it.
- **Each commit starts one round at most,** and all that is asked for one commit has that round's number. The round is
  written down before its reviewer is asked. One whose reviewer stops without leaving a review waits for the next push,
  and is then started again as part of that commit's round. A reviewer has stopped when it has ended, or is at its
  prompt with its turn over and asks the user nothing.
- **A round whose reviewer never started is tried again.** The daemon may have stopped in the middle of the start, or
  the start failed for a reason that passes. The next read of the pull request starts the same round for the same
  commit, with the reviewer an earlier try made if it made one. The daemon chooses that reviewer's session id and writes
  it on the round before it starts it, and the round names the review it follows. If its reviewer is gone, the round
  goes to the one that left that review, else to a new one in its place, never to another reviewer of the branch. After
  three tries it waits for the next push.
- **A paused board, the weekly usage hold and usage pacing hold a round.** Neither waking nor starting a reviewer
  happens while the implementer's board is paused, the week's usage is at the hold crews wait at (`crewUsageHold`, 90%
  by default), or a harness its waiting reviewers run on is past a usage level the user set for that board
  (`usagePacing`, ADR-0025). A round starts paid agents with nobody watching, so with no level set it stops where crews
  stop. The weekly hold reads what crews read: Claude's week, whichever harness the reviewers run on. However old that
  reading, it holds until the week resets or a newer reading of the week is under the hold; no reading is no hold. One
  with no reset time holds only until it is 15 minutes old (ADR-0025). A harness past its level holds the round of all
  the waiting reviewers, as for a flow. The push isn't lost: the first read of the pull request after that, within a
  minute, starts its round.
- **Only the reviewer's own file is a review.** The branch under review is checked out where the review is written, so
  the daemon follows no link there, reads nothing over 1 MB, and passes over a review file the branch brought: one the
  checkout had before the reviewer started, noted then, or one that is as a commit has it, under any capitals and as git
  would store it. That comparison runs no filter the repo's own config names (ADR 0027). A file that can't be compared
  counts as the branch's: git can't read the checkout or hash the file, or the branch has that file and an attribute
  picks a filter for it. A reviewer there leaves its review under a name the branch hasn't.
- **A stranger's fork starts none.** A pull request is found by its branch's name, which anyone can give a branch of
  theirs. One from a fork counts only when the implementer recorded it or pushed its own commits to that fork.
- **A push after an approval starts none**, and nor does one in a running crew, whose loop has rounds of its own.

## Waking a reviewer without being asked

Watches report to the user or the agent's lead and don't act on an agent. This is an exception, and a narrow one: the
reviewer was asked for a review, it asked for changes, and the changes have come. It is on by default because that is
the point of keeping the reviews. It can be turned off for every huddle in Settings, and for one huddle in its Watches.
Reviews are kept either way. The daemon still approves, merges and posts nothing.

## Considered and rejected

- **Copying the review file to a folder as the reviewer closes.** It loses the round, the commit and the verdict, and
  misses a worktree removed any other way. The copies already made for role templates stay as they are.
- **Starting a fresh reviewer every round.** It costs a whole reading of the change again, and the reviewer that found
  the problem is the one that knows whether it is fixed.
- **Using the Review tab's rounds.** Those belong to one implementer and a button the user presses, with a cap and a
  merge at the end. Most reviewers are started by agents and are never on that tab.
