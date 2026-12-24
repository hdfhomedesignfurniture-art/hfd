const { runStudioJobWorker } = require("./app");

let stopping = false;
process.once("SIGINT", () => { stopping = true; });
process.once("SIGTERM", () => { stopping = true; });

runStudioJobWorker({ shouldStop: () => stopping }).catch(error => {
  console.error("HFD AI Studio worker stopped:", error.message);
  process.exitCode = 1;
});
