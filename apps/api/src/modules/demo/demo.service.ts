import { randomBytes } from "node:crypto";
import type { DemoSessionResponse } from "@pixforge/shared";
import { env } from "../../config/env.js";
import { db, type Database } from "../../db/index.js";
import { apiKeys, webhookEndpoints, workspaces } from "../../db/schema.js";
import { encryptSecret, sha256Hex } from "../../lib/crypto.js";
import { generateWebhookSecret } from "../webhooks/webhooks.service.js";

const DEMO_SESSION_TTL_MS = 24 * 60 * 60 * 1_000;
const DEMO_RATE_LIMIT_RPM = 120;

export function generateDemoApiKey(): string {
  return `sk_test_${randomBytes(24).toString("hex")}`;
}

export interface DemoService {
  createDemoSession(): Promise<DemoSessionResponse>;
}

export interface CreateDemoServiceOptions {
  database?: Database;
  masterKeyHex?: string;
  demoWebhookBaseUrl?: string;
  nowProvider?: () => Date;
}

export function createDemoService(options: CreateDemoServiceOptions = {}): DemoService {
  const database = options.database ?? db;
  const masterKeyHex = options.masterKeyHex ?? env.WEBHOOK_SECRET_MASTER_KEY;
  const demoWebhookBaseUrl =
    options.demoWebhookBaseUrl ?? `http://${env.HOST}:${env.PORT}`;
  const nowProvider = options.nowProvider ?? (() => new Date());

  return {
    async createDemoSession(): Promise<DemoSessionResponse> {
      const now = nowProvider();
      const expiresAt = new Date(now.getTime() + DEMO_SESSION_TTL_MS);

      const rawApiKey = generateDemoApiKey();
      const keyPrefix = rawApiKey.slice(0, 16);
      const keyHash = sha256Hex(rawApiKey);

      const rawWebhookSecret = generateWebhookSecret();
      const secretEncrypted = encryptSecret(rawWebhookSecret, masterKeyHex);
      const demoWebhookUrl = `${demoWebhookBaseUrl.replace(/\/$/, "")}/internal/demo-webhook`;

      return database.transaction(async (tx) => {
        const [workspace] = await tx
          .insert(workspaces)
          .values({
            name: `PixForge Demo (${now.toISOString().slice(0, 10)})`,
            isDemo: true,
            expiresAt,
            createdAt: now,
          })
          .returning();

        if (!workspace) {
          throw new Error("Failed to create ephemeral demo workspace");
        }

        await tx.insert(apiKeys).values({
          workspaceId: workspace.id,
          name: "Playground Ephemeral Key",
          keyPrefix,
          keyHash,
          rateLimitRpm: DEMO_RATE_LIMIT_RPM,
          createdAt: now,
        });

        const [endpoint] = await tx
          .insert(webhookEndpoints)
          .values({
            workspaceId: workspace.id,
            url: demoWebhookUrl,
            secretEncrypted,
            isActive: true,
            isInternalDemo: true,
            simulateMode: "NONE",
            createdAt: now,
          })
          .returning();

        if (!endpoint) {
          throw new Error("Failed to create internal demo webhook endpoint");
        }

        return {
          workspaceId: workspace.id,
          apiKey: rawApiKey,
          expiresAt: expiresAt.toISOString(),
          endpoint: {
            id: endpoint.id,
            url: endpoint.url,
            simulateMode: endpoint.simulateMode,
            secret: rawWebhookSecret,
          },
        };
      });
    },
  };
}
