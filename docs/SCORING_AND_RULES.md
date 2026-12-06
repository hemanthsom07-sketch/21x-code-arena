# Scoring and competition rules (as implemented, final-event build)

**Where the rules live:** the database records trusted facts when the judge sets a verdict (`question_results`, written only by a trigger);
the ranking order is applied in `supabase/functions/_shared/scoring.ts`. Students read the board from a precomputed snapshot
(`get_leaderboard()`), rebuilt by the `leaderboard` / `submit` Edge Functions. The browser never sends or computes a score or a time.

## Points
- Each question has `points` (set by the admin). A student earns them **once**, on their **first accepted** submission.
- **Every wrong attempt before that accepted answer costs 5 points** (Event settings: "Points lost per wrong attempt"). A question never goes below **0**.
  Example: a 100-point question solved after 3 wrong attempts scores 85. Solved after 20 or more wrong attempts scores 0 (still counts as solved).
- **Penalised verdicts:** Wrong Answer, Runtime Error, Time Limit Exceeded.
- **Not penalised:** Compilation Error, Judge Error (our fault, e.g. judge down), anything after the first acceptance, anything after the challenge closed.
- Unsolved questions never lose points (trying a hard question cannot hurt you).
- Changing the point penalty applies to answers accepted from then on; press **Monitoring -> Recompute scores** to re-score earlier ones.

## Time
Two server-recorded times per solved question (the browser clock is never used):
- **Elapsed:** from the question's release (its challenge's unlock: the earlier of a manual unlock and the scheduled time) to the first accepted answer.
- **Solve time:** from the first time the student opened the question to the first accepted answer. If a student never opened it through the site,
  solve time equals elapsed, so skipping the timer cannot help.
- Locking a challenge forgets its old manual unlock time, so a later re-schedule is measured from the new release.

## Ranking (best first)
1. More points.
2. Less total elapsed time.
3. Less total solve time.
4. Fewer wrong attempts.
5. Earlier last accepted answer.

Only entries equal on all five share a rank (1, 2, 2, 4); display order among exact ties is by name then id. Anyone with at least one solved
question is ranked (even at 0 points). Disabled accounts disappear from the board.

Worked example (100-point question): Asha solves it after 3 wrong attempts -> 85 points. Ben solves it first try -> 100 points. Ben ranks above Asha.
If both had 100 points, less elapsed time wins; then less solve time; then fewer wrong attempts; then the earlier last accepted answer.

## Limits per student (reset at 00:00 IST; admins are exempt; judge faults do not count)
- 40 runs and 25 submissions per day (Event settings). A question has at most 15 test cases. Source code is at most 32 KB.
- 3 s between runs, 10 s between submissions.

## Deadlines and pauses (enforced in the database for Run and Submit)
In order: account disabled -> challenge not released -> challenge closed (`closes_at`) -> event not started / ended -> submissions paused. Admins are exempt.

## Things to know
- **Changing a question's points after students have solved it:** existing results keep the points they earned; use **Recompute scores** to rebuild.
- **Re-judging** submissions is not supported.
- The leaderboard shows names and departments to all active students (never roll numbers, emails or ids). Hide it with "Students can see the leaderboard".
- The overall board refreshes within about 30 s of a new accepted answer; the page re-reads it every 3 minutes (or press Refresh).
