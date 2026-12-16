const test = require("node:test");
const assert = require("node:assert/strict");
const { startRecoveryLoop } = require("../../lib/queues/recovery-loop");

const settle = () => new Promise((resolve) => setImmediate(resolve));

test("slow recovery never overlaps, including the pending activity reconciliation", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const calls = [];
  let finishDispatch;
  let finishActivity;
  const stop = startRecoveryLoop({
    recover: async () => {
      calls.push("dispatch");
      await new Promise((resolve) => { finishDispatch = resolve; });
      calls.push("activity");
      await new Promise((resolve) => { finishActivity = resolve; });
    },
    onError: assert.fail,
  });
  t.after(stop);
  t.mock.timers.tick(120_000);
  assert.deepEqual(calls, ["dispatch"]);
  finishDispatch();
  await settle();
  t.mock.timers.tick(120_000);
  assert.deepEqual(calls, ["dispatch", "activity"]);
  finishActivity();
  await settle();
  t.mock.timers.tick(14_999);
  assert.equal(calls.length, 2);
  t.mock.timers.tick(1);
  assert.deepEqual(calls, ["dispatch", "activity", "dispatch"]);
  stop();
  finishDispatch();
  await settle();
  finishActivity();
  await settle();
});

test("failure backoff doubles, caps at five minutes, and resets after success", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const delays = [];
  let attempts = 0;
  let failing = true;
  const stop = startRecoveryLoop({
    recover: async () => {
      attempts++;
      if (failing) throw new Error("MongoDB unavailable");
    },
    onError: (error, { retryInMs }) => {
      assert.equal(error.message, "MongoDB unavailable");
      delays.push(retryInMs);
    },
  });
  t.after(stop);
  await settle();
  for (const delay of [30_000, 60_000, 120_000, 240_000, 300_000, 300_000]) {
    assert.equal(delays.at(-1), delay);
    const previousAttempts = attempts;
    t.mock.timers.tick(delay - 1);
    await settle();
    assert.equal(attempts, previousAttempts);
    t.mock.timers.tick(1);
    await settle();
    assert.equal(attempts, previousAttempts + 1);
  }
  failing = false;
  t.mock.timers.tick(300_000);
  await settle();
  const recoveredAttempts = attempts;
  t.mock.timers.tick(14_999);
  assert.equal(attempts, recoveredAttempts);
  failing = true;
  t.mock.timers.tick(1);
  await settle();
  assert.equal(attempts, recoveredAttempts + 1);
  assert.equal(delays.at(-1), 30_000);
});

test("stopping during an attempt prevents a late retry", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let finish;
  let attempts = 0;
  const stop = startRecoveryLoop({
    recover: () => {
      attempts++;
      return new Promise((resolve) => { finish = resolve; });
    },
    onError: assert.fail,
  });
  stop();
  finish();
  await settle();
  t.mock.timers.tick(600_000);
  assert.equal(attempts, 1);
});

test("synchronous recovery failures also back off and scheduled retries can be stopped", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let attempts = 0;
  const delays = [];
  const stop = startRecoveryLoop({
    recover: () => { attempts++; throw new Error("Unavailable"); },
    onError: (_error, { retryInMs }) => delays.push(retryInMs),
  });
  await settle();
  assert.deepEqual(delays, [30_000]);
  stop();
  t.mock.timers.tick(600_000);
  assert.equal(attempts, 1);
});
