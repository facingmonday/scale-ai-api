const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const Module = require("node:module");
const { JSDOM } = require("jsdom");
const dom = new JSDOM("<!doctype html><html><body></body></html>", {
  url: "https://example.test",
  pretendToBeVisual: true,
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
global.requestAnimationFrame = (fn) => setTimeout(fn, 0);
global.cancelAnimationFrame = clearTimeout;
global.ResizeObserver = class {
  observe() {}
  unobserve() {}
  disconnect() {}
};
window.matchMedia = () => ({
  matches: false,
  addEventListener() {},
  removeEventListener() {},
});
HTMLElement.prototype.scrollIntoView = () => {};
HTMLElement.prototype.scrollTo = () => {};
global.IS_REACT_ACT_ENVIRONMENT = true;
const React = require("react");
const {
  render,
  screen,
  fireEvent,
  waitFor,
  cleanup,
  act,
} = require("@testing-library/react");
require("esbuild-register/dist/node").register({
  jsx: "automatic",
  supported: { "dynamic-import": false },
});
const root = path.resolve(__dirname, "../../apps/web/src");
const load = Module._load;
const classId = "111111111111111111111111";
const roundId = "222222222222222222222222";
let auth, location, histories, submitImpl, submitted, cancelled, pollImpl;
let unregisterDraft, studentLookups;
const h = React.createElement;
Module._load = function (request, parent, isMain) {
  if (request === "react-router-dom") return { useLocation: () => location };
  const resolved = request.startsWith("@/")
    ? path.join(root, request.slice(2))
    : request.startsWith(".") && parent
      ? path.resolve(path.dirname(parent.filename), request)
      : request;
  const name = resolved.replace(/\.(tsx?|jsx?)$/, "");
  if (name === path.join(root, "context/AuthContext"))
    return { useAuth: () => auth };
  if (name === path.join(root, "components/assistant-ui/tooltip-icon-button"))
    return {
      TooltipIconButton: ({ tooltip, children, ...props }) =>
        h("button", { "aria-label": tooltip, ...props }, children),
    };
  if (name === path.join(root, "components/assistant-ui/markdown-text"))
    return {
      MarkdownText: () => {
        const { useAuiState } = load.call(
          this,
          "@assistant-ui/react",
          parent,
          isMain,
        );
        return h(
          "span",
          null,
          useAuiState((s) =>
            s.message.content
              .filter((p) => p.type === "text")
              .map((p) => p.text)
              .join(""),
          ),
        );
      },
    };
  if (name === path.join(root, "services/studentChat")) {
    return {
      studentChat: Module._load.call(
        this,
        "./teacherChat",
        { filename: path.join(root, "services/studentChat.ts") },
        isMain,
      ).teacherChat,
    };
  }
  if (name === path.join(root, "services/teacherChat"))
    return {
      chatError: (error) => error.message,
      teacherChat: {
        history: async (classroomId) => ({
          runs: histories[classroomId] || [],
          before: null,
        }),
        rounds: async () => ({
          data: [{ id: roundId, title: "Round 2", resultCount: 3 }],
          defaultRoundId: roundId,
          hasMore: false,
        }),
        round: async (_classroom, id) => ({
          round: { id, title: "Selected round", resultCount: 2 },
        }),
        students: async () => {
          studentLookups++;
          return { data: [], hasMore: false };
        },
        submit: async (...args) => {
          submitted.push(args);
          return submitImpl(...args);
        },
        run: (...args) => pollImpl(...args),
        cancel: async (_classroom, id) => {
          cancelled.push(id);
          return {
            run: {
              ...histories[classId][0],
              status: "cancelling",
              progress: "Stopping…",
            },
          };
        },
      },
    };
  return load.call(this, resolved, parent, isMain);
};
const {
  default: TeacherChat,
} = require("../../apps/web/src/components/AIComponents/TeacherChat.tsx");
const {
  contextFromPath,
} = require("../../apps/web/src/utils/teacherChatContext.ts");
const {
  default: StudentChat,
} = require("../../apps/web/src/components/AIComponents/StudentChat.tsx");
const { draftStore } = require("../../apps/web/src/utils/studentChatDraft.ts");
function run(extra = {}) {
  return {
    id: "run1",
    clientMessageId: "message1",
    prompt: "Analyze",
    context: {},
    status: "completed",
    active: false,
    progress: "Complete",
    output: "Saved debrief",
    error: null,
    createdAt: new Date().toISOString(),
    toolWarnings: [],
    ...extra,
  };
}
test.beforeEach(() => {
  auth = {
    activeClassroom: { _id: classId, name: "Class A", role: "admin" },
    userRole: "org:admin",
    organization: { id: "org" },
    user: { id: "teacher" },
  };
  location = { pathname: "/challenges/" + roundId, search: "" };
  histories = {};
  submitted = [];
  cancelled = [];
  studentLookups = 0;
  submitImpl = async () => ({
    run: run({ active: true, status: "queued", output: "" }),
  });
  pollImpl = async () => ({
    run:
      histories[classId]?.[0] ||
      run({ active: true, status: "working", output: "" }),
  });
});
test.afterEach(() => {
  cleanup();
  unregisterDraft?.();
  unregisterDraft = null;
});
test.after(() => {
  Module._load = load;
  dom.window.close();
});
async function open() {
  fireEvent.click(
    await screen.findByRole("button", { name: "Open teacher assistant" }),
  );
  return screen.findByRole("complementary", { name: "Teacher assistant" });
}

test("student accounts never mount or display teacher chat", () => {
  auth.userRole = "org:member";
  auth.activeClassroom.role = "member";
  render(h(TeacherChat));
  assert.equal(
    screen.queryByRole("button", { name: "Open teacher assistant" }),
    null,
  );
});
test("page context never adopts a student from another selected classroom", () => {
  assert.deepEqual(
    contextFromPath(`/students/${roundId}`, `?classroomId=foreign`, classId),
    {},
  );
  assert.deepEqual(contextFromPath(`/students/${roundId}`, "", classId), {
    studentId: roundId,
  });
});
test("saved debriefs reopen in an expandable panel with round context", async () => {
  histories[classId] = [run()];
  render(h(TeacherChat));
  await open();
  await screen.findByText("Saved debrief");
  await waitFor(() =>
    assert.equal(
      screen.getByRole("combobox", { name: "Round" }).value,
      roundId,
    ),
  );
  fireEvent.click(screen.getByRole("button", { name: "Expand panel" }));
  assert.ok(screen.getByRole("button", { name: "Collapse panel" }));
  fireEvent.click(screen.getByRole("button", { name: "Close assistant" }));
  await open();
  await screen.findByText("Saved debrief");
});
test("duplicate send clicks submit one request and closing the panel does not cancel work", async () => {
  let resolve;
  submitImpl = () =>
    new Promise((done) => {
      resolve = done;
    });
  render(h(TeacherChat));
  await open();
  fireEvent.change(
    screen.getByRole("textbox", { name: "Ask about your class" }),
    { target: { value: "Create a debrief" } },
  );
  const button = screen.getByRole("button", { name: "Send" });
  fireEvent.click(button);
  fireEvent.click(button);
  await waitFor(() => assert.equal(submitted.length, 1));
  await act(async () =>
    resolve({ run: run({ active: true, status: "working", output: "" }) }),
  );
  fireEvent.click(screen.getByRole("button", { name: "Close assistant" }));
  assert.deepEqual(cancelled, []);
});
test("refresh restores a running task and Stop requests cancellation", async () => {
  histories[classId] = [
    run({
      active: true,
      status: "working",
      output: "",
      progress: "Reading classroom results…",
    }),
  ];
  render(h(TeacherChat));
  await open();
  await screen.findByText("Reading classroom results…");
  fireEvent.click(screen.getByRole("button", { name: "Stop" }));
  await waitFor(() => assert.deepEqual(cancelled, ["run1"]));
});
test("changing classrooms removes the previous teacher conversation", async () => {
  histories[classId] = [run()];
  const view = render(h(TeacherChat));
  await open();
  await screen.findByText("Saved debrief");
  auth = {
    ...auth,
    activeClassroom: {
      _id: "333333333333333333333333",
      name: "Class B",
      role: "admin",
    },
  };
  view.rerender(h(TeacherChat));
  await open();
  assert.equal(screen.queryByText("Saved debrief"), null);
});

function asStudent() {
  auth = {
    ...auth,
    userRole: "org:member",
    user: { id: "student" },
    activeClassroom: { ...auth.activeClassroom, role: "member" },
  };
}
async function openStudent() {
  fireEvent.click(
    await screen.findByRole("button", { name: "Open learning assistant" }),
  );
  await screen.findByRole("complementary", { name: "Learning assistant" });
  await waitFor(() =>
    assert.equal(
      screen.getByRole("combobox", { name: "Round" }).value,
      roundId,
    ),
  );
}
test("teacher accounts do not mount the student assistant", () => {
  render(h(StudentChat));
  assert.equal(
    screen.queryByRole("button", { name: "Open learning assistant" }),
    null,
  );
});
test("student panel provides coaching prompts with no student search or peer selector", async () => {
  asStudent();
  render(h(StudentChat));
  await openStudent();
  assert.ok(
    screen.getByRole("button", { name: "Explain this challenge’s variables" }),
  );
  assert.equal(screen.queryByRole("combobox", { name: "Student focus" }), null);
  assert.equal(screen.queryByRole("textbox", { name: "Find a student" }), null);
  assert.equal(studentLookups, 0);
});
test("draft values are read only on an opted-in send and consent resets after sending", async () => {
  asStudent();
  let reads = 0;
  const draft = {
    variables: { quantity: 12 },
    challengeVariableAnswers: { reason: "balance" },
  };
  unregisterDraft = draftStore.register({
    userId: "student",
    classroomId: classId,
    challengeId: roundId,
    read: () => {
      reads++;
      return draft;
    },
  });
  submitImpl = async (_classroom, prompt, context) => ({
    run: run({
      id: `run${submitted.length}`,
      prompt,
      context,
      output: "Consider the tradeoffs.",
    }),
  });
  render(h(StudentChat));
  await openStudent();
  const checkbox = screen.getByRole("checkbox", {
    name: /Include my current draft/,
  });
  assert.equal(checkbox.checked, false);
  const input = screen.getByRole("textbox", {
    name: "Ask about your learning",
  });
  fireEvent.change(input, { target: { value: "Explain the variables" } });
  fireEvent.click(screen.getByRole("button", { name: "Send" }));
  await waitFor(() => assert.equal(submitted.length, 1));
  await waitFor(() => assert.equal(input.value, ""));
  assert.equal(reads, 0);
  assert.equal(submitted[0][2].draft, undefined);
  fireEvent.click(checkbox);
  draft.variables.quantity = 24;
  fireEvent.change(input, { target: { value: "Review my draft" } });
  fireEvent.click(screen.getByRole("button", { name: "Send" }));
  await waitFor(() => assert.equal(submitted.length, 2));
  await waitFor(() => assert.equal(checkbox.checked, false));
  assert.equal(reads, 1);
  assert.equal(submitted[1][2].draft.variables.quantity, 24);
  assert.equal(submitted[1][2].studentId, undefined);
  assert.deepEqual(draft.variables, { quantity: 24 });
  await screen.findByText(/Included an unsubmitted draft snapshot/);
});
test("drafts from another user, classroom or challenge are never offered", async () => {
  asStudent();
  unregisterDraft = draftStore.register({
    userId: "other-student",
    classroomId: classId,
    challengeId: roundId,
    read: () => {
      throw new Error("Must not read foreign draft");
    },
  });
  render(h(StudentChat));
  await openStudent();
  assert.equal(
    screen.queryByRole("checkbox", { name: /Include my current draft/ }),
    null,
  );
});
test("student refresh restores work and closing the panel leaves it running", async () => {
  asStudent();
  histories[classId] = [
    run({
      active: true,
      status: "working",
      output: "",
      progress: "Reading your results…",
    }),
  ];
  render(h(StudentChat));
  await openStudent();
  await screen.findByText("Reading your results…");
  fireEvent.click(screen.getByRole("button", { name: "Close assistant" }));
  assert.deepEqual(cancelled, []);
  await openStudent();
  fireEvent.click(screen.getByRole("button", { name: "Stop" }));
  await waitFor(() => assert.deepEqual(cancelled, ["run1"]));
});
test("student classroom switching clears both conversation and draft-sharing consent", async () => {
  asStudent();
  histories[classId] = [run({ output: "Private class A answer" })];
  unregisterDraft = draftStore.register({
    userId: "student",
    classroomId: classId,
    challengeId: roundId,
    read: () => ({ variables: {}, challengeVariableAnswers: {} }),
  });
  const view = render(h(StudentChat));
  await openStudent();
  fireEvent.click(
    screen.getByRole("checkbox", { name: /Include my current draft/ }),
  );
  auth = {
    ...auth,
    activeClassroom: {
      ...auth.activeClassroom,
      _id: "333333333333333333333333",
      name: "Class B",
    },
  };
  view.rerender(h(StudentChat));
  await openStudent();
  assert.equal(screen.queryByText("Private class A answer"), null);
  assert.equal(
    screen.queryByRole("checkbox", { name: /Include my current draft/ }),
    null,
  );
});
