---
# fork-mirror: .macroscope/check-run-agents/test-signal.md@be521199aace1a0b446f4db4a1181ef994aaa1e2
name: Test Signal
on: [pr-change, pr-label, check-rerun]
paths:
  include:
    - "**/*.test.*"
  exclude:
    - ".repos/**"
context: [docs/internals/15_testing.md]
needs: [checkout]
---

# Test signal review

Review only the tests this pull request adds or grows, in changed `*.test.*` files outside `.repos/`. Tests it moves, renames, or deletes are not findings. Read `docs/internals/15_testing.md` (`## What to test`) first and hold new tests to it.

A new test earns permanent CI cost only when both hold:

1. It catches a realistic regression that TypeScript, schemas, lint, and existing tests miss.
2. Normal users would hit it and we would drop work to hotfix it, or it guards a high-consequence area (security, data loss, stuck or lost runs, protocols, migrations, git safety, or a documented performance budget) or a new server module's core behavior.

Flag exotic edges with harmless fallbacks, UI polish and copy, one-off tooling fixes, tests of type-guaranteed behavior, and duplicate coverage. Leave focused tests of new server modules, failure or retry propagation, and distinct high-consequence branches alone.

Name the test for each finding and give one concrete way to delete, trim, combine, or move it closer to the logic. Ask only for fewer or smaller tests, never for more coverage.
