const test = require("node:test");
const assert = require("node:assert/strict");
const Module = require("node:module");
const { JSDOM } = require("jsdom");
const { window } = new JSDOM("<!doctype html><body></body>", {
  url: "https://example.test/platform?school=campus",
});
for (const key of [
  "window",
  "document",
  "HTMLElement",
  "Node",
  "MutationObserver",
  "navigator",
  "sessionStorage",
  "localStorage",
  "FormData",
])
  Object.defineProperty(global, key, {
    value: window[key],
    configurable: true,
  });
global.IS_REACT_ACT_ENVIRONMENT = true;
require("esbuild-register/dist/node").register({ jsx: "automatic" });
const h = require("react").createElement;
const { BrowserRouter } = require("react-router-dom");
const {
  render,
  screen,
  cleanup,
  fireEvent,
  waitFor,
} = require("@testing-library/react");
const state = { platformAdmin: true, organization: { name: "North College" } };
const campus = { _id: "campus", name: "North College", fundingMode: "shared" };
const ada = { _id: "a", name: "Professor A", email: "a@example.test" };
const ben = { _id: "b", name: "Professor B", email: "b@example.test" };
const details = {
  teachers: [ada, ben],
  pending: [],
  rooms: [
    {
      _id: "room",
      name: "Spring seminar",
      ownership: "a",
      students: 0,
      fundingMode: "shared",
    },
  ],
  pools: [],
};
const directory = [
  {
    ...campus,
    modes: ["shared"],
    teachers: [{ ...ada, owned: 1, suspended: false }],
    pending: [{ id: "inv_1", emailAddress: "waiting@example.test" }],
    pools: [{ teacherId: null, floatingAvailable: 7, totalSeats: 12 }],
  },
  {
    _id: "other",
    name: "South College",
    fundingMode: "professor",
    modes: ["professor"],
    teachers: [{ ...ben, owned: 0, suspended: false }],
    pending: [],
    pools: [],
  },
];
const calls = [];
const mocked = {
  requestMessage: (error) => error.message,
  fundingLabels: {
    shared: "Shared school seats",
    professor: "Professor balances",
    student: "Student payments only",
  },
  schoolRequest: async (path, method = "GET", data, school) => {
    calls.push({ path, method, data, school });
    if (path === "/platform/teachers") return directory;
    if (method === "POST" && path === "/platform/organizations")
      return { ...data, _id: "new-campus" };
    if (method !== "GET") return {};
    if (path.includes("/credits"))
      return {
        balance: {
          totalSeats: 12,
          usedSeats: 3,
          reservedUnclaimed: 2,
          floatingAvailable: 7,
        },
        history: [
          {
            _id: "credit",
            referenceId: "pilot",
            quantity: 8,
            createdDate: "2026-11-01",
          },
        ],
      };
    if (path === "/platform/organizations")
      return [
        {
          ...campus,
          teachers: 2,
          teacherIds: ["a", "b"],
          rooms: 2,
          students: 3,
          seats: 4,
          used: 0,
        },
        {
          ...campus,
          _id: "other",
          name: "South College",
          teachers: 1,
          teacherIds: ["a"],
          rooms: 1,
          students: 2,
          seats: 3,
          used: 0,
        },
      ];
    if (path === "/platform/organizations/campus") return details;
    if (path === "/admin/class/room/teachers")
      return { teachers: details.teachers, ownerId: "a", assigned: ["a"] };
    throw Error(path);
  },
};
let Platform, SupportBanner, headers;
const load = Module._load;
try {
  Module._load = function (name, ...rest) {
    if (name === "@clerk/clerk-react") return { useClerk: () => ({}) };
    if (name === "@/context/AuthContext") return { useAuth: () => state };
    if (name === "@/services/platform") return mocked;
    if (name === "@/components/TeachingTeam")
      return require("../../apps/web/src/components/TeachingTeam.tsx");
    return load.call(this, name, ...rest);
  };
  ({
    default: Platform,
    SupportBanner,
  } = require("../../apps/web/src/pages/Platform.tsx"));
  headers = require("../../apps/web/src/services/base.tsx").default;
} finally {
  Module._load = load;
}
test.afterEach(() => {
  cleanup();
  sessionStorage.clear();
  calls.length = 0;
});
test("school console scopes team changes and clears prior support state", async () => {
  sessionStorage.setItem("scaleSchool", "previous");
  render(h(Platform));
  await screen.findByText("Spring seminar");
  assert.equal(sessionStorage.getItem("scaleSchool"), null);
  fireEvent.click(screen.getByRole("button", { name: "Teachers" }));
  fireEvent.click(
    await screen.findByRole("button", { name: "Assign co-teacher" }),
  );
  await waitFor(() =>
    assert.deepEqual(
      calls.find((c) => c.method === "PUT"),
      {
        path: "/admin/class/room/teachers/b",
        method: "PUT",
        data: { owner: false },
        school: "campus",
      },
    ),
  );
  fireEvent.change(screen.getByLabelText("Funding for new classrooms"), {
    target: { value: "professor" },
  });
  fireEvent.click(screen.getByText("Save settings"));
  await waitFor(() =>
    assert.deepEqual(calls.find((c) => c.method === "PATCH")?.data, {
      name: campus.name,
      fundingMode: "professor",
    }),
  );
});
test("an account needing MFA cannot query the console", () => {
  state.platformAdmin = false;
  state.platformMfaRequired = true;
  render(h(Platform));
  assert.ok(screen.getByText(/Enable two-factor/));
  assert.equal(calls.length, 0);
  state.platformAdmin = true;
  state.platformMfaRequired = false;
});
test("support requests preserve identity, target and exit link, excluding join links and the console", async () => {
  headers.setTokenGetter(async () => "real-user-session");
  sessionStorage.setItem("scaleSchool", "campus");
  sessionStorage.setItem("scaleRoom", "room");
  const read = async (path) => {
    window.history.replaceState(null, "", path);
    return headers.getHeaders();
  };
  const payload = await read("/gradebook");
  assert.equal(payload.Authorization, "Bearer real-user-session");
  assert.equal(payload["X-Platform-Organization"], "campus");
  assert.equal(payload["X-Platform-Classroom"], "room");
  render(h(BrowserRouter, null, h(SupportBanner)));
  assert.equal(
    screen.getByText("Exit support").getAttribute("href"),
    "/platform?school=campus",
  );
  assert.equal((await read("/platform"))["X-Platform-Organization"], undefined);
  assert.equal(
    (await read("/?orgId=another&classroomId=r"))["X-Platform-Organization"],
    undefined,
  );
  const billing = await read("/settings?pool=professor&teacher=a");
  assert.equal(billing["X-Billing-Mode"], "professor");
  assert.equal(billing["X-Billing-Teacher"], "a");
});

function openDirectory() {
  window.history.replaceState(null, "", "/platform?teachers");
  render(h(Platform));
  return screen.findByText(ada.name);
}
const button = (name) => screen.getByRole("button", { name });
const click = (name) => fireEvent.click(button(name));
const set = (label, value) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
const mutations = () => calls.filter((c) => c.method !== "GET");
test("dashboard counts each teacher once across schools and still sums classrooms", async () => {
  window.history.replaceState(null, "", "/platform");
  render(h(Platform));
  await screen.findByText("School directory");
  assert.equal(
    screen.getByText("Teachers").nextElementSibling.textContent,
    "2",
  );
  assert.equal(
    screen.getByText("Classrooms").nextElementSibling.textContent,
    "3",
  );
});

test("cross-school invitations exclude existing memberships by ID even when filtered", async (t) => {
  directory[1].teachers.push({
    ...ada,
    name: "Alias",
    email: "alias@example.test",
    suspended: true,
  });
  t.after(() => directory[1].teachers.pop());
  await openDirectory();
  set("Filter by institution", "campus");
  click("Manage a@example.test at North College");
  click("Invite to another institution");
  assert.deepEqual(
    Array.from(screen.getByLabelText("Institution").options, (o) => o.value),
    ["", "new"],
  );
});

test("typing an existing or pending email clears an ineligible preselection", async () => {
  await openDirectory();
  set("Filter by institution", "campus");
  click("Invite teacher");
  const select = screen.getByLabelText("Institution");
  assert.equal(select.value, "campus");
  set("Teacher email", "A@EXAMPLE.TEST");
  assert.equal(select.value, "");
  assert.deepEqual(
    Array.from(select.options, (o) => o.value),
    ["", "other", "new"],
  );
  set("Teacher email", "waiting@example.test");
  assert.equal(select.options.length, 3);
  set("Teacher email", "new@example.test");
  assert.equal(select.options.length, 4);
  assert.equal(mutations().length, 0);
});

test("a new institution can be created and invited to without leaving Teacher Management", async () => {
  await openDirectory();
  assert.deepEqual(
    calls.map((c) => c.path),
    ["/platform/teachers"],
  );
  click("Invite teacher");
  set("Teacher email", "Invite@school.edu");
  set("Institution", "new");
  set("Institution name", "East College");
  set("Funding for new classrooms", "professor");
  click("Create and send invitation");
  await screen.findByText("Invitation sent to invite@school.edu.");
  assert.deepEqual(
    mutations().map(({ path, method, data }) => ({ path, method, data })),
    [
      {
        path: "/platform/organizations",
        method: "POST",
        data: { name: "East College", fundingMode: "professor" },
      },
      {
        path: "/platform/organizations/new-campus/invitations",
        method: "POST",
        data: { email: "invite@school.edu" },
      },
    ],
  );
});
test("the teacher directory filters, confirms access changes and handles pending invitations", async () => {
  await openDirectory();
  set("Search teachers", "waiting");
  assert.equal(screen.queryByText(ada.name), null);
  click("Manage waiting@example.test at North College");
  click("Resend");
  assert.equal(mutations().length, 0);
  click("Resend");
  await screen.findByText("Invitation resent to waiting@example.test.");
  assert.equal(
    mutations()[0].path,
    "/platform/organizations/campus/invitations/inv_1?resend=true",
  );
  set("Search teachers", "");
  await screen.findByText(ada.name);
  click("Manage a@example.test at North College");
  assert.equal(button("Revoke access").disabled, true);
  click("Suspend access");
  assert.equal(mutations().length, 1);
  click("Suspend access");
  await screen.findByText(
    "Suspended access for a@example.test at North College.",
  );
  assert.deepEqual(mutations()[1], {
    path: "/platform/organizations/campus/teachers/a",
    method: "PATCH",
    data: { suspended: true },
    school: undefined,
  });
});
test("grants preview an exact teacher balance and protect reserved seats", async () => {
  await openDirectory();
  click("Manage b@example.test at South College");
  click("Manage seats");
  await screen.findByText("Grant history");
  assert.equal(button("Reverse").disabled, true);
  assert.ok(
    calls.some(
      (c) => c.path === "/platform/organizations/other/credits?teacherId=b",
    ),
  );
  set("Complimentary seats", "5");
  set("Grant reference", "spring-1");
  click("Review grant");
  assert.equal(mutations().length, 0);
  assert.ok(screen.getByText(/from 7 to 12/));
  click("Confirm grant");
  await screen.findByText(/Granted 5 complimentary/);
  assert.deepEqual(mutations()[0], {
    path: "/platform/organizations/other/credits",
    method: "POST",
    data: { quantity: 5, teacherId: "b", referenceId: "spring-1" },
    school: undefined,
  });
});
test("past professor grants remain visible without enabling new grants for suspended teachers", async (t) => {
  const school = directory[1];
  const teacher = school.teachers[0];
  teacher.suspended = true;
  school.pools.push({
    teacherId: teacher._id,
    floatingAvailable: 7,
    totalSeats: 12,
  });
  t.after(() => {
    teacher.suspended = false;
    school.pools.pop();
  });
  await openDirectory();
  click("Manage b@example.test at South College");
  click("View history");
  await screen.findByText("Grant history");
  assert.ok(screen.getByText("pilot"));
  assert.equal(screen.queryByLabelText("Complimentary seats"), null);
  assert.equal(mutations().length, 0);
});
test("retrying a failed invitation reuses the newly created school", async (t) => {
  const original = mocked.schoolRequest;
  let fail = true;
  t.mock.method(mocked, "schoolRequest", async (...args) => {
    const result = await original(...args);
    if (args[0].endsWith("/invitations") && fail) {
      fail = false;
      throw Error("Simulated delivery failure");
    }
    return result;
  });
  await openDirectory();
  click("Invite teacher");
  set("Teacher email", "first@school.edu");
  set("Institution", "new");
  set("Institution name", "West College");
  click("Create and send invitation");
  await screen.findByRole("alert");
  assert.equal(screen.getByLabelText("Institution").value, "new-campus");
  click("Send invitation");
  await screen.findByText("Invitation sent to first@school.edu.");
  assert.deepEqual(
    mutations().map((c) => c.path),
    [
      "/platform/organizations",
      "/platform/organizations/new-campus/invitations",
      "/platform/organizations/new-campus/invitations",
    ],
  );
});
