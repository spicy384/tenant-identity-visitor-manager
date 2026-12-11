/**
 * Reads Security's mail on a thread of its own (mail-worker.js), with a time limit and a
 * memory limit. The mail comes from outside: anyone can send to the shared mailbox, and the
 * readers (.msg, .eml, PDF text) are this app's own. A message that would keep one of them
 * busy for ever, or use all the memory, costs that message and nothing else: its thread is
 * stopped, the message is passed over, and the staff pages and kiosks never wait on it.
 *
 * One message is read at a time; the thread is kept for the next and let go when idle.
 */
const path = require("path");
const { Worker } = require("worker_threads");

const TIMEOUT_MS = 20 * 1000;
const MEMORY_MB = 256;
const IDLE_MS = 60 * 1000;

function fail(status, message) {
  const error = new Error(message);
  error.status = status;
  return error;
}

const bytes = (data) => (data && !Buffer.isBuffer(data) ? Buffer.from(data.buffer, data.byteOffset, data.byteLength) : data);

function createMailReader({ timeoutMs = TIMEOUT_MS, memoryMb = MEMORY_MB, idleMs = IDLE_MS } = {}) {
  let worker = null;
  let busy = null;
  let idle = null;
  const queue = [];

  function settle(error, result) {
    if (!busy) return;
    const job = busy;
    busy = null;
    clearTimeout(job.timer);
    if (error) job.reject(error);
    else job.resolve(result);
    next();
  }

  function stop() {
    const w = worker;
    worker = null;
    if (w) w.terminate().catch(() => {});
  }

  function spawn() {
    const w = new Worker(path.join(__dirname, "mail-worker.js"), { resourceLimits: { maxOldGenerationSizeMb: memoryMb } });
    w.unref();
    w.on("message", (m) => {
      if (worker !== w) return;
      if (!m.ok) return settle(fail(m.status || 400, m.error || "That message can't be read."));
      if (m.message) for (const a of m.message.attachments || []) a.data = bytes(a.data);
      if (m.found?.pdf) m.found.pdf = bytes(m.found.pdf);
      return settle(null, { message: m.message, found: m.found });
    });
    // It ran out of memory, or stopped some other way: the message it was reading is given up on.
    const gone = () => {
      if (worker !== w) return;
      worker = null;
      settle(fail(400, "That message can't be read: it needs more memory than a message may use."));
    };
    w.on("error", gone);
    w.on("exit", gone);
    worker = w;
  }

  function next() {
    if (busy) return;
    clearTimeout(idle);
    if (!queue.length) {
      idle = setTimeout(stop, idleMs);
      idle.unref();
      return;
    }
    busy = queue.shift();
    if (!worker) spawn();
    busy.timer = setTimeout(() => {
      stop();
      settle(fail(400, "That message can't be read: it took too long."));
    }, timeoutMs);
    worker.postMessage(busy.job);
  }

  const run = (job) => new Promise((resolve, reject) => {
    queue.push({ job, resolve, reject });
    next();
  });

  return {
    /** What a message is: { kind: "alarm" | "guard" | null, ... } as security-mail.js's classify gives it. */
    classify: async (message) => (await run({ message })).found,
    /** An email file (.msg or .eml) taken apart and sorted: { message, found }. */
    readFile: (file) => run({ file }),
    stop
  };
}

module.exports = { createMailReader };
