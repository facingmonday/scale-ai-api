# Classroom teaching tools

A completed, published challenge after week zero can produce a lesson PDF, an editable debrief PowerPoint and a teacher discussion PDF. Teachers find the files under **Files** in the challenge and at the root of the classroom Vault. They can attach another private classroom file or detach it while keeping the original.

## Operation

- Run the API, web app and workers from the same release. The automation worker uses the existing MongoDB connection, OpenAI client and private Vault storage. The API and workers must share the same `SCALE_WORKSPACE_ID` and Vault bucket. The optional `TEACHING_TOOLS_AI_MODEL` overrides the existing debrief model selection.
- Generation defaults to enabled. Platform administrators can manage the master switch and each file type in the Schools view, school details and classroom list. Assigned teachers manage shared classroom preferences in **Automation**. A restriction at any level wins. Enabling a master switch preserves the previous individual settings.
- The completion event records a durable marker. The worker claims it separately from existing automations. One teaching run per classroom challenge keeps the original semester cutoff, definitions, selected concepts and individual file statuses. A worker checks permissions before generating and publishing. A failed file gets up to three attempts, 30 seconds apart. A crashed worker's lease expires after ten minutes.
- Earlier challenges do not automatically generate files during deployment. Teachers can use **Generate** on an eligible completed challenge. Older challenges without snapshots use the available classroom definitions and completion dates. A changed result flags the affected files. Teachers can regenerate them while their tool is enabled.
- The lesson writer receives only the general topic and tradeoff. The guide receives those concepts and anonymous class summaries. The debrief uses saved metrics and the student leaderboard query. When the student leaderboard changes or cannot be verified, the Vault serves a saved presentation without rankings. Downloads already saved outside SCALE remain unchanged.
- Template version 5 adds five definitions to Supply Chain 101 during the existing startup sync. The new template defaults count waste and inventory in units and record gross margin in dollars. Existing definitions with matching keys, active classrooms and previous ledgers are preserved. Teaching tools contain no Supply Chain calculations.

## Verification

Run `npm run test:unit` and `npm run build:web` from the repository root. The teaching integration suite uses an isolated MongoDB server, simulated Clerk and OpenAI responses and in-memory storage. It renders real PDFs and inspects the editable slide XML.

Before a production rollout, complete a test challenge with held feedback, verify the private downloads from both teacher views, then release feedback. Check the rankings against the student leaderboard. Disable a tool and confirm the saved file still opens. Confirm that a student and a support administrator cannot retrieve the file by its download URL. Check a second classroom with custom metrics and a different school to verify isolation.
