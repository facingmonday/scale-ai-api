/** Run immediately, then schedule only after the previous attempt settles. */
function startRecoveryLoop({
  recover,
  onError,
  intervalMs = 15_000,
  maxBackoffMs = 300_000,
}) {
  let stopped = false;
  let timer;
  let delayMs = intervalMs;

  async function run() {
    try {
      await recover();
      delayMs = intervalMs;
    } catch (error) {
      delayMs = Math.min(delayMs * 2, maxBackoffMs);
      onError(error, { retryInMs: delayMs });
    } finally {
      if (!stopped) {
        timer = setTimeout(run, delayMs);
        timer.unref();
      }
    }
  }

  void run();
  return function stop() {
    stopped = true;
    clearTimeout(timer);
  };
}

module.exports = { startRecoveryLoop };
