import { env } from "../config/env.js";
import { encryptSecret, sha256Hex } from "../lib/crypto.js";
import { closeDb, db } from "./index.js";
import { apiKeys, webhookEndpoints, workspaces } from "./schema.js";

const DEMO_WORKSPACE_ID = "00000000-0000-4000-8000-000000000001";
const DEMO_API_KEY_ID = "00000000-0000-4000-8000-000000000002";
const DEMO_WEBHOOK_ENDPOINT_ID = "00000000-0000-4000-8000-000000000003";

const DEMO_RAW_API_KEY =
  process.env.DEMO_API_KEY ?? "sk_test_pixforge_demo_000000000000000000000000";
const DEMO_API_KEY_PREFIX = DEMO_RAW_API_KEY.slice(0, 16);
const DEMO_WEBHOOK_RAW_SECRET =
  process.env.DEMO_WEBHOOK_SECRET ?? "whsec_pixforge_demo_secret_0000000000000000";

async function seed(): Promise<void> {
  const apiKeyHash = sha256Hex(DEMO_RAW_API_KEY);
  const demoWebhookUrl = `http://${env.HOST}:${env.PORT}/internal/demo-webhook`;
  const secretEncrypted = encryptSecret(
    DEMO_WEBHOOK_RAW_SECRET,
    env.WEBHOOK_SECRET_MASTER_KEY
  );

  const result = await db.transaction(async (tx) => {
    const insertedWorkspace = await tx
      .insert(workspaces)
      .values({
        id: DEMO_WORKSPACE_ID,
        name: "PixForge Demo Workspace",
        isDemo: true,
        expiresAt: null,
      })
      .onConflictDoNothing({ target: workspaces.id })
      .returning({ id: workspaces.id });

    const insertedApiKey = await tx
      .insert(apiKeys)
      .values({
        id: DEMO_API_KEY_ID,
        workspaceId: DEMO_WORKSPACE_ID,
        name: "Demo Test API Key",
        keyPrefix: DEMO_API_KEY_PREFIX,
        keyHash: apiKeyHash,
        rateLimitRpm: 120,
      })
      .onConflictDoNothing()
      .returning({ id: apiKeys.id });

    const insertedWebhook = await tx
      .insert(webhookEndpoints)
      .values({
        id: DEMO_WEBHOOK_ENDPOINT_ID,
        workspaceId: DEMO_WORKSPACE_ID,
        url: demoWebhookUrl,
        secretEncrypted,
        isActive: true,
        isInternalDemo: true,
        simulateMode: "NONE",
      })
      .onConflictDoNothing({ target: webhookEndpoints.id })
      .returning({ id: webhookEndpoints.id });

    return {
      workspaceCreated: insertedWorkspace.length > 0,
      apiKeyCreated: insertedApiKey.length > 0,
      webhookCreated: insertedWebhook.length > 0,
    };
  });

  console.log("[seed] PixForge demo seed completed:");
  console.log(
    `  - Workspace (${DEMO_WORKSPACE_ID}): ${result.workspaceCreated ? "created" : "already exists"}`
  );
  console.log(
    `  - API Key (${DEMO_API_KEY_PREFIX}... / sha256 stored): ${result.apiKeyCreated ? "created" : "already exists"}`
  );
  console.log(
    `  - Demo Webhook (${demoWebhookUrl}, AES-256-GCM secret): ${result.webhookCreated ? "created" : "already exists"}`
  );
}

seed()
  .catch((error) => {
    console.error("[seed] Failed to seed database:", error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await closeDb();
  });
