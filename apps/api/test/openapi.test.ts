import { describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";

describe("OpenAPI 3.1 Specification Endpoint (GET /openapi.json)", () => {
  it("serves OpenAPI 3.1.0 covering all PixForge routes and security headers", async () => {
    const app = await buildApp();
    const res = await app.inject({ method: "GET", url: "/openapi.json" });

    expect(res.statusCode).toBe(200);
    const doc = res.json();

    expect(doc.openapi).toBe("3.1.0");
    expect(doc.info.title).toBe("PixForge API");
    expect(doc.components.securitySchemes.bearerAuth).toBeDefined();
    expect(doc.components.headers["X-PixForge-Signature"]).toBeDefined();
    expect(doc.components.headers["X-RateLimit-Limit"]).toBeDefined();
    expect(doc.components.headers["Idempotency-Replayed"]).toBeDefined();

    const expectedPaths = [
      "/health",
      "/openapi.json",
      "/v1/demo/session",
      "/v1/charges",
      "/v1/charges/{id}",
      "/v1/sandbox/charges/{id}/pay",
      "/v1/webhooks/endpoints",
      "/v1/webhooks/endpoints/{id}",
      "/v1/webhooks/deliveries",
      "/v1/webhooks/deliveries/{id}",
      "/v1/webhooks/deliveries/{id}/replay",
      "/v1/events/stream",
    ];

    for (const p of expectedPaths) {
      expect(doc.paths[p], `Missing OpenAPI path ${p}`).toBeDefined();
    }

    await app.close();
  });
});
