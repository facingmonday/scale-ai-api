const test = require("node:test");
const assert = require("node:assert/strict");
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
  "HTMLInputElement",
  "Element",
  "Node",
  "MutationObserver",
  "sessionStorage",
  "localStorage",
  "getComputedStyle",
])
  global[key] = dom.window[key];
Object.defineProperty(global, "navigator", {
  value: dom.window.navigator,
  configurable: true,
});
global.requestAnimationFrame = (fn) => setTimeout(fn, 0);
global.cancelAnimationFrame = clearTimeout;
global.IS_REACT_ACT_ENVIRONMENT = true;
const React = require("react");
const {
  render,
  fireEvent,
  screen,
  waitFor,
  cleanup,
  act,
} = require("@testing-library/react");
require("esbuild-register/dist/node").register({ jsx: "automatic" });
const classroom = { _id: "classroom", startingCapital: 32123.45 };
let rosterId, saved;
const noop = () => null;
const mocks = {
  "react-router-dom": { useNavigate: () => noop },
  "../../../context/AuthContext": {
    useAuth: () => ({ activeClassroom: classroom }),
  },
  "../../../context/GlobalContext": { useGlobalContext: noop },
  "../../../services/profile": {
    getStudentStore: async () => ({ data: null, memberStudentId: rosterId }),
    create: async (payload) => {
      saved = payload;
    },
  },
  "../../../utils": { getErrorMessage: String },
  "../../../components/Layouts/BasicLayout": ({ children }) => children,
  "../../../components/AIComponents/AITextField": ({
    label,
    value,
    onChange,
  }) =>
    React.createElement("input", {
      "aria-label": label,
      value,
      onChange: (e) => onChange(e.target.value),
    }),
  "../../../components/AIComponents/Image/Image": noop,
  "@/components/LoadingOverlay": ({ loading }) => (loading ? "Loading" : null),
  "../../../components/Alert": noop,
};
const load = Module._load;
Module._load = function (request, ...args) {
  return mocks[request] ?? load.call(this, request, ...args);
};
const Profile =
  require("../../apps/web/src/pages/Student/Profile/Profile.tsx").default;
Module._load = load;
test.afterEach(cleanup);
test.after(() => dom.window.close());

for (const id of ["roster-1", ""]) {
  test(
    "store setup submits branding only with " +
      (id ? "enrolled" : "manually entered") +
      " student ID",
    async () => {
      rosterId = id;
      saved = undefined;
      await act(async () => {
        render(React.createElement(Profile));
      });
      assert.ok(!screen.queryByText("Loading"));
      assert.ok(screen.getByText(/32,123\.45/));
      assert.equal(screen.getAllByRole("textbox").length, id ? 2 : 3);
      const button = screen.getByRole("button", { name: "Create Your Store" });
      const change = (label, value) =>
        fireEvent.change(screen.getByLabelText(label), { target: { value } });
      change("Store name", " Ripple ");
      assert.equal(button.disabled, true);
      change("Store description", "A neighborhood cafe");
      if (!id) {
        assert.equal(button.disabled, true);
        change(/Student ID/, "manual-1");
      }
      await waitFor(() => assert.equal(button.disabled, false));
      fireEvent.click(button);
      await waitFor(() =>
        assert.deepEqual(saved, {
          classroomId: classroom._id,
          studentId: id || "manual-1",
          shopName: "Ripple",
          storeDescription: "A neighborhood cafe",
          imageUrl: "",
        }),
      );
    },
  );
}
