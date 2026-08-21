import { WEBHOOK_PORT } from "./src/config";
import { startServer } from "./src/server";
import { logger } from "./src/logger";
import { resetStaleProcessing } from "./src/queue";
import { runWorkerLoop } from "./src/worker";

const recovered = resetStaleProcessing();
if (recovered > 0) {
  console.log(`recovered ${recovered} stale in-flight item(s) after restart`);
}

runWorkerLoop();

logger.info("starting formatter webhook listener", { port: WEBHOOK_PORT });
startServer(WEBHOOK_PORT);