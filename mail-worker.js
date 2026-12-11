/**
 * The thread that reads Security's mail (mail-reader.js starts it). An email file is taken
 * apart and a message is sorted into alarm notice, guard report or neither here, away from
 * the thread that answers requests: a file made to take for ever, or all the memory, stops
 * this thread and nothing else.
 */
const { parentPort } = require("worker_threads");
const { readMailFile } = require("./mail-files");
const { classify } = require("./security-mail");

/** Bytes arrive from the other thread as a plain array of them. */
const bytes = (data) => (data ? Buffer.from(data.buffer, data.byteOffset, data.byteLength) : data);

parentPort.on("message", (job) => {
  try {
    const message = job.file ? readMailFile(bytes(job.file)) : job.message;
    if (!job.file) for (const a of message.attachments || []) a.data = bytes(a.data);
    const found = classify(message);
    parentPort.postMessage({ ok: true, message: job.file ? message : null, found });
  } catch (error) {
    parentPort.postMessage({ ok: false, status: error.status || null, error: String(error.message || error) });
  }
});
