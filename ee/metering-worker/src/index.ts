// Varlock's runtime must load before the generated ENV is read (docs/features/env-config.md).
import "@varlock/cloudflare-integration/init";
import { createWorker } from "./app";
import { ENV } from "./env.generated";

export default createWorker({
  readSecrets: () => ENV.METERING_LOG_STREAM_SECRETS,
  readApiTokens: () => ({
    operator: ENV.METERING_OPERATOR_TOKEN,
    usageRead: ENV.METERING_USAGE_READ_TOKEN,
  }),
});
