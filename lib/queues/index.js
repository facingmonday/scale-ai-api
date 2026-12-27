const Queue = require("bull");
const Redis = require("redis");

// Redis configuration
const redisConfig = {
  host: process.env.REDIS_HOST || "localhost",
  port: Number(process.env.REDIS_PORT || 6379),
  username: process.env.REDIS_USERNAME || undefined,
  password: process.env.REDIS_PASSWORD || undefined,
  db: Number(process.env.REDIS_DB || 0), // Ensure db is a number
};

// Determine if TLS should be used for Redis connections
const redisTlsEnabled =
  String(process.env.REDIS_TLS || "").toLowerCase() === "true" ||
  String(redisConfig.port) === "25061"; // Default DO Valkey TLS port
const redisTlsInsecure =
  String(process.env.REDIS_TLS_INSECURE || "").toLowerCase() === "true";

// Optional: rate limit simulation jobs to reduce upstream API 429s when concurrency increases
const simulationRateLimitMax = parseInt(
  process.env.SIMULATION_RATE_LIMIT_MAX || "",
  10
);
const simulationRateLimitDurationMs = parseInt(
  process.env.SIMULATION_RATE_LIMIT_DURATION_MS || "",
  10
);
const simulationLimiter =
  Number.isFinite(simulationRateLimitMax) &&
  simulationRateLimitMax > 0 &&
  Number.isFinite(simulationRateLimitDurationMs) &&
  simulationRateLimitDurationMs > 0
    ? { max: simulationRateLimitMax, duration: simulationRateLimitDurationMs }
    : null;

// Optional: rate limit email jobs to avoid hammering Clerk/SendGrid in bursts.
// Enabled by default with conservative settings; override via env vars as needed.
// Set EMAIL_RATE_LIMIT_MAX=0 to disable entirely.
const emailRateLimitMaxRaw = process.env.EMAIL_RATE_LIMIT_MAX;
const emailRateLimitDurationMsRaw = process.env.EMAIL_RATE_LIMIT_DURATION_MS;

const emailRateLimitMax =
  emailRateLimitMaxRaw === undefined || emailRateLimitMaxRaw === ""
    ? 1
    : parseInt(emailRateLimitMaxRaw, 10);
const emailRateLimitDurationMs =
  emailRateLimitDurationMsRaw === undefined || emailRateLimitDurationMsRaw === ""
    ? 1000
    : parseInt(emailRateLimitDurationMsRaw, 10);
const emailLimiter =
  Number.isFinite(emailRateLimitMax) &&
  emailRateLimitMax > 0 &&
  Number.isFinite(emailRateLimitDurationMs) &&
  emailRateLimitDurationMs > 0
    ? { max: emailRateLimitMax, duration: emailRateLimitDurationMs }
    : null;

// Create Redis client for Bull
const redisOptions = {
  ...redisConfig,
  ...(redisTlsEnabled ? { tls: {} } : {}),
  // Bull specific options for better connection stability
  maxRetriesPerRequest: null,
  enableReadyCheck: false,
  enableOfflineQueue: true,
  // Additional options for better job recovery
  retryDelayOnFailover: 100,
  // Keep connection alive
  keepAlive: 30000,
  // Add connection retry logic
  retryDelayOnClusterDown: 300,
};

// Queue configurations
const QUEUE_NAMES = {
  EMAIL_SENDING: "email-sending",
  SIMULATION: "simulation",
  SIMULATION_BATCH: "simulation-batch",
  OUTCOME_PROCESSING: "challenge-outcome-processing",
  AUTOMATION_TASK: "challenge-automation-task",
  TEACHER_CHAT: "teacher-chat",
  STUDENT_CHAT: "student-chat",
};

// Keep delayed work and repeat schedules out of a fresh semester.
if (process.env.SCALE_WORKSPACE_ID) {
  for (const key of Object.keys(QUEUE_NAMES))
    QUEUE_NAMES[key] = process.env.SCALE_WORKSPACE_ID + "-" + QUEUE_NAMES[key];
}

// Log Redis configuration for debugging
console.log(
  `🔍 Redis configuration: host=${redisConfig.host}, port=${redisConfig.port}, db=${redisConfig.db} (from REDIS_DB=${process.env.REDIS_DB || "not set"})`
);
if (simulationLimiter) {
  console.log(
    `⏱️ Simulation queue limiter enabled: max=${simulationLimiter.max} per durationMs=${simulationLimiter.duration}`
  );
}
if (emailLimiter) {
  console.log(
    `⏱️ Email queue limiter enabled: max=${emailLimiter.max} per durationMs=${emailLimiter.duration}`
  );
}

// Create queues
const queues = {
  studentChat: new Queue(QUEUE_NAMES.STUDENT_CHAT, {
    redis: redisOptions,
    defaultJobOptions: { removeOnComplete: true, removeOnFail: 50 },
    settings: { lockDuration: 120000 },
  }),
  teacherChat: new Queue(QUEUE_NAMES.TEACHER_CHAT, {
    redis: redisOptions,
    defaultJobOptions: { removeOnComplete: true, removeOnFail: 50 },
    settings: { lockDuration: 120000 },
  }),
  emailSending: new Queue(QUEUE_NAMES.EMAIL_SENDING, {
    redis: redisOptions,
    ...(emailLimiter ? { limiter: emailLimiter } : {}),
    defaultJobOptions: {
      removeOnComplete: 500, // Keep more completed jobs for visibility
      removeOnFail: 100, // Keep more failed jobs for debugging
      attempts: 3,
      backoff: {
        type: "exponential",
        delay: 1000,
      },
    },
  }),

  simulation: new Queue(QUEUE_NAMES.SIMULATION, {
    redis: redisOptions,
    ...(simulationLimiter ? { limiter: simulationLimiter } : {}),
    defaultJobOptions: {
      // Simulation runs can be long; allow generous timeout and retries
      timeout: 10 * 60 * 1000, // 10 minutes
      removeOnComplete: 10,
      removeOnFail: 50,
      attempts: 3,
      backoff: {
        type: "exponential",
        delay: 1000,
      },
    },
    settings: {
      // Keep the lock long enough for long-running AI calls
      lockDuration: 10 * 60 * 1000, // 10 minutes
    },
  }),

  simulationBatch: new Queue(QUEUE_NAMES.SIMULATION_BATCH, {
    redis: redisOptions,
    defaultJobOptions: {
      // Batch jobs are async; keep timeouts short (pollers should be quick)
      timeout: 2 * 60 * 1000, // 2 minutes
      removeOnComplete: 50,
      removeOnFail: 100,
      attempts: 3,
      backoff: {
        type: "exponential",
        delay: 1000,
      },
    },
  }),

  outcomeProcessing: new Queue(QUEUE_NAMES.OUTCOME_PROCESSING, {
    redis: redisOptions,
    defaultJobOptions: {
      // Outcome processing can be moderately long (auto-gen + job creation), but should not be hours.
      timeout: 15 * 60 * 1000, // 15 minutes
      removeOnComplete: 50,
      removeOnFail: 100,
      attempts: 3,
      backoff: {
        type: "exponential",
        delay: 1000,
      },
    },
  }),

  automationTask: new Queue(QUEUE_NAMES.AUTOMATION_TASK, {
    redis: redisOptions,
    defaultJobOptions: {
      // Agent runs can be long-running (LLM prompts, PDF renders etc). Allow generous timeout.
      timeout: 10 * 60 * 1000, // 10 minutes
      removeOnComplete: 50,
      removeOnFail: 100,
      attempts: 3,
      backoff: {
        type: "exponential",
        delay: 1000,
      },
    },
  }),
};

// Attach event listeners for better visibility into Redis/Bull state
for (const [name, queue] of Object.entries(queues)) {
  queue.on("ready", () => {
    const client = queue.client;
    const db =
      client?.options?.db || client?.options?.database || redisConfig.db;
    console.log(`🟢 Queue ${name} is ready (Redis connected to DB ${db})`);
  });

  queue.on("error", (err) => {
    const message = (err && err.message) || String(err);
    console.error(`🔴 Queue ${name} error:`, message);
  });

  queue.on("stalled", (job) => {
    const id = job && job.id ? job.id : "unknown";
    console.warn(`⚠️  Queue ${name} stalled job: ${id}`);
  });

  queue.on("failed", (job, err) => {
    const id = job && job.id ? job.id : "unknown";
    const message = (err && err.message) || String(err);
    console.error(`❌ Queue ${name} job failed: ${id} - ${message}`);
  });
}

// Proactively check connectivity at startup (non-blocking)
(async () => {
  try {
    await Promise.all(
      Object.entries(queues).map(async ([name, q]) =>
        q
          .isReady()
          .then(() => console.log(`✅ Queue ${name} connection verified`))
          .catch((e) =>
            console.error(
              `🔴 Queue ${name} failed initial readiness check:`,
              (e && e.message) || String(e)
            )
          )
      )
    );
  } catch (_) {
    // individual errors already logged
  }
})();

// Queue statistics and monitoring
const getQueueStats = async () => {
  const stats = {};

  for (const [name, queue] of Object.entries(queues)) {
    try {
      const [waiting, active, completed, failed, delayed] = await Promise.all([
        queue.getWaiting(),
        queue.getActive(),
        queue.getCompleted(),
        queue.getFailed(),
        queue.getDelayed(),
      ]);

      stats[name] = {
        waiting: waiting.length,
        active: active.length,
        completed: completed.length,
        failed: failed.length,
        delayed: delayed.length,
        total:
          waiting.length +
          active.length +
          completed.length +
          failed.length +
          delayed.length,
      };
    } catch (error) {
      console.error(`Error getting stats for queue ${name}:`, error.message);
      stats[name] = { error: error.message };
    }
  }

  return stats;
};

// Check for pending jobs on startup
const checkPendingJobs = async () => {
  console.log("🔍 Checking for pending jobs in queues...");

  for (const [name, queue] of Object.entries(queues)) {
    try {
      const [waiting, active, delayed, failed] = await Promise.all([
        queue.getWaiting(),
        queue.getActive(),
        queue.getDelayed(),
        queue.getFailed(),
      ]);

      const totalPending = waiting.length + active.length + delayed.length;

      if (totalPending > 0) {
        console.log(
          `📋 Queue ${name}: ${waiting.length} waiting, ${active.length} active, ${delayed.length} delayed, ${failed.length} failed`
        );
      } else {
        console.log(`✅ Queue ${name}: No pending jobs`);
      }
    } catch (error) {
      console.error(`❌ Error checking queue ${name}:`, error.message);
    }
  }
};

// Graceful shutdown
const closeQueues = async (timeoutMs = 5000) => {
  console.log("Closing Bull queues...");

  // Add timeout to prevent hanging
  const timeoutPromise = new Promise((resolve) => {
    setTimeout(() => {
      console.warn("⚠️  Queue close timeout - forcing shutdown");
      resolve();
    }, timeoutMs);
  });

  const closePromise = Promise.all(
    Object.values(queues).map(async (queue) => {
      try {
        await queue.close();
      } catch (error) {
        console.error(`Error closing queue:`, error.message);
      }
    })
  );

  await Promise.race([closePromise, timeoutPromise]);
  console.log("All queues closed");
};

/**
 * Ensure queue connection is ready, wait for reconnection if needed
 */
const ensureQueueReady = async (queue, queueName, timeoutMs = 5000) => {
  const startTime = Date.now();

  while (Date.now() - startTime < timeoutMs) {
    try {
      const client = queue.client;
      if (client && client.status === "ready") {
        return true;
      }

      if (client && (client.status === "close" || client.status === "end")) {
        console.log(
          `🔄 Queue ${queueName} connection closed, waiting for reconnection...`
        );
      }

      await queue.isReady();
      return true;
    } catch (error) {
      if (Date.now() - startTime >= timeoutMs) {
        throw new Error(
          `Queue ${queueName} connection timeout: ${error.message}`
        );
      }
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
  }

  throw new Error(`Queue ${queueName} connection timeout after ${timeoutMs}ms`);
};

module.exports = {
  queues,
  QUEUE_NAMES,
  getQueueStats,
  checkPendingJobs,
  closeQueues,
  redisConfig,
  ensureQueueReady,
  /**
   * Verify Redis connectivity and basic operations, including XADD to a test stream
   */
  async verifyRedisConnectivity() {
    const client = Redis.createClient({
      socket: {
        host: redisConfig.host,
        port: Number(redisConfig.port),
        tls: redisTlsEnabled,
        ...(redisTlsInsecure ? { rejectUnauthorized: false } : {}),
      },
      password: redisConfig.password,
      database: Number(redisConfig.db),
    });

    const result = {
      ping: null,
      setGet: null,
      xadd: null,
      error: null,
    };

    try {
      const start = Date.now();
      await client.connect();

      // PING
      const pingRes = await client.ping();
      result.ping = {
        ok: pingRes === "PONG",
        response: pingRes,
        ms: Date.now() - start,
      };

      // SET/GET
      const testKey = `kikits:redis:selftest:${Date.now()}`;
      const testVal = `ok-${Math.random().toString(36).slice(2, 8)}`;
      await client.set(testKey, testVal, { EX: 10 });
      const got = await client.get(testKey);
      result.setGet = { ok: got === testVal, wrote: testVal, read: got };

      // XADD to test stream
      const stream = "kikits:selftest:stream";
      const id = await client.xAdd(stream, "*", {
        event: "startup",
        ts: String(Date.now()),
      });
      result.xadd = { ok: Boolean(id), id };

      await client.quit();
      return result;
    } catch (e) {
      result.error = e.message || String(e);
      try {
        await client.quit();
      } catch (_) {}
      return result;
    }
  },
};
