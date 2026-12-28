# Vexi — Operating Rules

1. **NO LOOPS.** Every task has a definition of done. Once done, move on and never re-audit or rewrite work that a previous prompt marked closed in `PROGRESS.md`, unless a real bug is found (log it first).
2. **Max 2 fix-and-retest attempts per problem.** If it still fails, write it to `BLOCKERS.md` with the evidence and move on.
3. **Max 1 research pass per topic.** Save findings to `docs/RESEARCH.md` and do not re-research it.
4. **Do not stop for questions.** Anything requiring user input goes in `BLOCKERS.md`, then continue with unblocked work.
5. **No demo/mock/placeholder logic in real code paths.** Mocks are allowed only inside `test/`.
6. **Human-style code:** simple, consistent, few comments (only for the "why"), no over-engineering.
7. **Never weaken or delete a test to pass.** Real command output only. Short, specific commits. Secrets only in `.env`.
8. **Before finishing, update `PROGRESS.md`:** done, test results, deviations, next prompt's starting point.
9. **Do not start the UI.**
