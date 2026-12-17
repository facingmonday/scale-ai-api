const test = require("node:test");
const assert = require("node:assert/strict");
const Module = require("node:module");
const { JSDOM } = require("jsdom");
const dom = new JSDOM("<!doctype html><body></body>", {
  url: "https://example.test",
});
for (const key of [
  "window",
  "document",
  "HTMLElement",
  "Element",
  "Node",
  "MutationObserver",
  "getComputedStyle",
])
  global[key] = dom.window[key];
Object.defineProperty(global, "navigator", {
  value: dom.window.navigator,
  configurable: true,
});
global.IS_REACT_ACT_ENVIRONMENT = true;
require("esbuild-register/dist/node").register({ jsx: "automatic" });
const h = require("react").createElement;
const {
  screen,
  render,
  fireEvent,
  cleanup,
  waitFor,
} = require("@testing-library/react");
const { MemoryRouter } = require("react-router-dom");
const {
  readCourseFile,
  mappedRows,
  mapHeaders,
} = require("../../apps/web/src/utils/courseFiles.ts");
const original = Module._load;
const calls = [];
const setup = {
  capital: 15000,
  checks: [],
  steps: [
    "Course",
    "Simulation",
    "Enrollment",
    "Roster",
    "Grading",
    "Schedule",
    "Launch",
  ].map((name) => ({ name, done: false, tab: "details" })),
};
const mocks = {
  "primereact/dialog": {
    Dialog: ({ visible, children }) => (visible ? children : null),
  },
  "../utils": { getErrorMessage: (e) => e.message },
  "../context/AuthContext": {
    useAuth: () => ({ organization: { id: "org" } }),
  },
  "../services/classroom": {
    default: {
      semester: async (...args) => {
        calls.push(args);
        return setup;
      },
    },
    __esModule: true,
  },
  "../services/studentActivity": {
    fetchSubmissions: async () => ({
      timezone: "America/Chicago",
      entries: [
        {
          at: "2026-09-10T10:00:00Z",
          source: "student",
          action: "submit",
          title: "Week one",
          challengeId: "one",
          answers: { variables: { price: 0 } },
        },
        {
          at: "2026-09-11T10:00:00Z",
          source: "student",
          action: "update",
          title: "Week one",
          challengeId: "one",
          answers: { variables: { price: 5 } },
          receipt: "r1",
          delivery: "Skipped",
        },
      ],
    }),
  },
  "../services/gradebook": {
    __esModule: true,
    default: {
      blackboard: async (id, table, map, digest) => {
        calls.push({ id, table, map, digest });
        return digest
          ? new Blob(["data"])
          : {
              digest: "checked",
              matched: 1,
              issues: [],
              changes: [{ line: 2, column: 2, previous: "3", score: 5 }],
            };
      },
    },
  },
  "../services/licensing": {
    __esModule: true,
    default: {
      previewRoster: async (id, input) => {
        calls.push({ id, input });
        return {
          digest: "preview",
          counts: { update: 0, add: 1, unchanged: 0, review: 0 },
          rows: [],
          available: null,
        };
      },
      importRoster: async (id, input) => {
        calls.push({ id, input });
        return { imported: 1, invalid: 0 };
      },
    },
  },
};
Module._load = function (request, ...rest) {
  if (Object.hasOwn(mocks, request)) return mocks[request];
  return original.call(this, request, ...rest);
};
const {
  MySubmissions,
} = require("../../apps/web/src/components/SubmissionHistory.tsx");
const SemesterSetup =
  require("../../apps/web/src/components/SemesterSetup.tsx").default;
const BlackboardExport =
  require("../../apps/web/src/components/BlackboardExport.tsx").default;
const RosterUpload =
  require("../../apps/web/src/components/RosterUpload.tsx").default;
Module._load = original;
test.afterEach(() => {
  cleanup();
  calls.length = 0;
});
const bb = new File(
  [
    Buffer.from(
      '\ufeff"Username"\t"Student ID"\t"Quiz [Total Pts: 5 Score] |123"\r\n"learner"\t"0001"\t"3"\r\n',
      "utf16le",
    ),
  ],
  "gradebook.xls",
);
test("tab-delimited Blackboard and registration files retain identifiers", async () => {
  const table = await readCourseFile(bb);
  const [student] = mappedRows(table, mapHeaders(table[0]));
  assert.equal(student.studentId, "0001");
  assert.equal(student.lmsUsername, "learner");
  assert.equal(table[1][2], "3");
});
test("student preview cannot create a seat or submission", async () => {
  render(
    h(MemoryRouter, null, h(SemesterSetup, { classroom: { _id: "class" } })),
  );
  fireEvent.click(await screen.findByText("Preview as Student"));
  for (const label of [
    "Start challenge",
    "Submit sample",
    "See example results",
  ])
    fireEvent.click(screen.getByText(label));
  assert.ok(screen.getByText(/Sample profit/));
  assert.equal(calls.length, 1);
  assert.equal(calls[0][1], false);
});
test("My Submissions displays changes from zero and an independent receipt", async () => {
  render(h(MySubmissions, { classroomId: "class" }));
  fireEvent.click(screen.getByText("My Submissions"));
  assert.ok(await screen.findByText("Changed from 0"));
  assert.ok(screen.getByText(/Receipt #r1/));
});
test("pasted roster edits require a new preview and retain padded IDs", async () => {
  render(h(RosterUpload, { classroomId: "class", done: () => {} }));
  const input = screen.getByLabelText("Registration CSV");
  fireEvent.change(input, {
    target: { value: "Email,Student ID\nlearner@example.edu,0008" },
  });
  fireEvent.click(screen.getByText("Apply CSV edits"));
  await screen.findByText(/Check column mapping/);
  fireEvent.click(screen.getByText("Preview roster"));
  await screen.findByText("Import reviewed changes");
  assert.equal(calls[0].input.rows[0].studentId, "0008");
  fireEvent.change(input, { target: { value: "Email\nother@example.edu" } });
  assert.equal(screen.queryByText("Import reviewed changes"), null);
});
test("roster upload sends mapped fields and requires a preview before import", async () => {
  render(h(RosterUpload, { classroomId: "class", done: () => {} }));
  fireEvent.change(screen.getByLabelText("Registration roster"), {
    target: {
      files: [
        new File(
          ["Email Address,Ignored\nlearner@uark.edu,private"],
          "roster.csv",
        ),
      ],
    },
  });
  await waitFor(() =>
    assert.equal(screen.getByText("Preview roster").disabled, false),
  );
  assert.equal(calls.length, 0);
  fireEvent.click(screen.getByText("Preview roster"));
  fireEvent.click(await screen.findByText("Import reviewed changes"));
  await waitFor(() => assert.equal(calls.length, 2));
  assert.equal(calls[1].input.rows[0].email, "learner@uark.edu");
  assert.ok(!JSON.stringify(calls[1]).includes("private"));
  assert.equal(calls[1].input.digest, "preview");
});
test("Blackboard changes require explicit mapping and preview, and remapping clears download", async () => {
  render(
    h(BlackboardExport, {
      classroomId: "class",
      columns: [{ id: "one", title: "Quiz", pointsPossible: 5 }],
    }),
  );
  fireEvent.click(screen.getByText("Export to Blackboard"));
  fireEvent.change(screen.getByLabelText("Blackboard gradebook"), {
    target: { files: [bb] },
  });
  const select = await screen.findByRole("combobox");
  assert.ok(screen.getByText("Preview changes").disabled);
  fireEvent.change(select, { target: { value: "2" } });
  fireEvent.click(screen.getByText("Preview changes"));
  assert.ok(await screen.findByText("Download reviewed CSV"));
  assert.ok(screen.getByText("1 student matched · 1 score change · 0 issues"));
  assert.ok(screen.getByText(/keeps its existing Blackboard grade/));
  assert.equal(calls[0].map[0].column, 2);
  fireEvent.change(select, { target: { value: "-1" } });
  assert.equal(screen.queryByText("Download reviewed CSV"), null);
});
