# Verify opening cash before releasing results

The historical Challenge 1 repair procedure was retired with the fresh database rollout. Its database updates are incompatible with the current ledger. Use the following checks on a newly seeded classroom.

1. Confirm that the classroom displays the intended starting capital and operating defaults.
2. Check that each participating store has exactly one Week 0 entry. Opening and closing cash must match the classroom starting capital, with zero net cash change.
3. Run the challenge preview and inspect the baseline and any configured absence penalty.
4. Verify that each round opens at the previous closing balance. Closing cash must equal opening cash plus the course’s net cash change.
5. Review classroom-wide distributions and compare individual decisions before releasing feedback. Branding must have no financial effect.

If any check fails, hold feedback and investigate the classroom configuration and ledger history. Do not restore a template over a live competition.
