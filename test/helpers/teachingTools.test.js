const test = require("node:test");
const assert = require("node:assert/strict");
const Module = require("node:module");
const { JSDOM } = require("jsdom");
const { window } = new JSDOM("<!doctype html><body></body>", {
  url: "https://example.test/",
});
for (const key of [
  "window",
  "document",
  "HTMLElement",
  "Node",
  "MutationObserver",
  "navigator",
  "Event",
]) {
  Object.defineProperty(global, key, {
    value: window[key],
    configurable: true,
  });
}
global.IS_REACT_ACT_ENVIRONMENT = true;
require("esbuild-register/dist/node").register({ jsx: "automatic" });
const { createElement: h } = require("react");
const {
  render,
  screen,
  cleanup,
  fireEvent,
  waitFor,
} = require("@testing-library/react");
const requests = [],
  downloads = [];
const api = {
  requestMessage: (err) => err.message,
  schoolRequest: async (...args) => {
    requests.push(args);
    const [path, method, body] = args;
    if (path.endsWith("/settings"))
      return {
        values: {
          master: true,
          lesson: true,
          debrief: true,
          guide: method !== "PATCH" || body.guide,
        },
        blocked: { debrief: "organization" },
      };
    return {
      files: [
        {
          _id: "saved",
          teachingTool: "lesson",
          title: "Tradeoffs",
          name: "Tradeoffs.pdf",
          outdated: false,
        },
      ],
      complete: true,
      status: { lesson: "off", debrief: "failed", guide: "empty" },
    };
  },
};
const original = Module._load;
let Controls, Files;
try {
  Module._load = function (name, ...rest) {
    if (name === "@/services/platform") return api;
    if (name === "@/services/vault")
      return { downloadFile: async (...args) => downloads.push(args) };
    return original.call(this, name, ...rest);
  };
  Controls =
    require("../../apps/web/src/components/TeachingControls.tsx").default;
  Files = require("../../apps/web/src/components/TeachingFiles.tsx").default;
} finally {
  Module._load = original;
}

test.afterEach(() => {
  cleanup();
  requests.length = 0;
  downloads.length = 0;
});

test("teacher settings identify school restrictions and submit only the requested switch", async () => {
  render(h(Controls, { level: "classroom", classroom: "C" }));
  await screen.findByText("Off in school settings");
  assert.ok(screen.getByRole("switch", { name: /Debrief/ }).disabled);
  fireEvent.click(screen.getByRole("switch", { name: /Discussion/ }));
  await waitFor(() =>
    assert.equal(
      screen.getByRole("switch", { name: /Discussion/ }).checked,
      false,
    ),
  );
  assert.deepEqual(
    requests.find((r) => r[1] === "PATCH"),
    ["/teaching-tools/settings", "PATCH", { guide: false }, undefined, "C"],
  );
});

test("challenge files preserve downloads while disabled and let teachers retry only the failed tool", async () => {
  render(h(Files, { classroom: "C", challenge: "R" }));
  fireEvent.click(
    await screen.findByRole("button", { name: "Download Tradeoffs" }),
  );
  await waitFor(() =>
    assert.deepEqual(downloads, [["C", "saved", "Tradeoffs.pdf"]]),
  );
  assert.equal(screen.queryByText("Regenerate"), null);
  assert.ok(screen.getByText("No class results are available to discuss."));
  await waitFor(() => assert.equal(screen.getByText("Retry").disabled, false));
  fireEvent.click(screen.getByText("Retry"));
  await waitFor(() =>
    assert.ok(
      requests.some(
        ([path, method]) =>
          method === "POST" && path === "/teaching-tools/R/generate/debrief",
      ),
    ),
  );
});
