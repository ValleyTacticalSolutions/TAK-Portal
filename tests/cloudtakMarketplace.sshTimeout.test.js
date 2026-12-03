"use strict";

// #224: a remote command that times out must be stopped, not just disconnected.
// Otherwise a docker compose build keeps running and recreates the container
// the failed-install cleanup just removed.
const assert = require("assert");
const { EventEmitter } = require("events");
const remote = require("../services/cloudtakMarketplace.ssh");

function fakeClient(log) {
  const conn = new EventEmitter();
  conn.connect = () => setImmediate(() => conn.emit("ready"));
  conn.end = () => log.push("end");
  conn.destroy = () => log.push("destroy");
  conn.exec = (cmd, opts, cb) => {
    const stream = new EventEmitter();
    stream.stderr = new EventEmitter();
    stream.write = (s) => log.push(`write:${JSON.stringify(s)}`);
    stream.signal = (name) => {
      log.push(`signal:${name}`);
      if (name === "TERM") setImmediate(() => stream.emit("close", null)); // command dies on TERM
    };
    cb(null, stream);
  };
  return conn;
}

(async () => {
  const log = [];
  const result = await remote.execOverSsh(
    { host: "host1", port: 22, username: "user", privateKey: "k" },
    "docker compose up --build",
    50,
    null,
    () => fakeClient(log),
    false
  );
  assert.strictEqual(result.ok, false);
  assert.strictEqual(result.message, "SSH command timed out.", "timeout message, not Cancelled");
  assert.ok(!result.cancelled);
  assert.ok(log.includes("signal:INT"), `remote command must be interrupted: ${log}`);
  assert.ok(log.includes("signal:TERM"), `remote command must be terminated: ${log}`);
  assert.ok(log.includes("destroy"), "connection dropped after stopping the command");
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
