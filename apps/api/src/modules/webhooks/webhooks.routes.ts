import {
  createWebhookEndpointSchema,
  listWebhookDeliveriesQuerySchema,
  updateWebhookEndpointSchema,
} from "@pixforge/shared";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import {
  createWebhooksService,
  type WebhooksService,
} from "./webhooks.service.js";
import type { WebhookJobEnqueuer } from "../../workers/webhook.queue.js";

const uuidParamSchema = z.object({
  id: z.string().uuid("id must be a valid UUID"),
});

export interface WebhooksRoutesOptions {
  webhooksService?: WebhooksService;
  webhookEnqueuer?: WebhookJobEnqueuer;
}

export async function registerWebhooksRoutes(
  app: FastifyInstance,
  options: WebhooksRoutesOptions = {}
): Promise<void> {
  const service =
    options.webhooksService ??
    createWebhooksService({ enqueuer: options.webhookEnqueuer });

  app.get("/v1/webhooks/endpoints", async (request, reply) => {
    const endpoints = await service.listEndpoints(request.workspaceId);
    return reply.status(200).send({ data: endpoints });
  });

  app.post("/v1/webhooks/endpoints", async (request, reply) => {
    const input = createWebhookEndpointSchema.parse(request.body);
    const created = await service.createEndpoint(request.workspaceId, input);
    return reply.status(201).send(created);
  });

  app.patch("/v1/webhooks/endpoints/:id", async (request, reply) => {
    const { id } = uuidParamSchema.parse(request.params);
    const input = updateWebhookEndpointSchema.parse(request.body);
    const updated = await service.updateEndpoint(request.workspaceId, id, input);
    return reply.status(200).send(updated);
  });

  app.get("/v1/webhooks/deliveries", async (request, reply) => {
    const query = listWebhookDeliveriesQuerySchema.parse(request.query);
    const result = await service.listDeliveries(request.workspaceId, query);
    return reply.status(200).send(result);
  });

  app.get("/v1/webhooks/deliveries/:id", async (request, reply) => {
    const { id } = uuidParamSchema.parse(request.params);
    const detail = await service.getDeliveryById(request.workspaceId, id);
    return reply.status(200).send(detail);
  });

  app.post("/v1/webhooks/deliveries/:id/replay", async (request, reply) => {
    const { id } = uuidParamSchema.parse(request.params);
    const result = await service.replayDelivery(request.workspaceId, id);
    return reply.status(202).send(result);
  });
}
