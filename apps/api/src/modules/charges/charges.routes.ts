import { createChargeSchema, listChargesQuerySchema } from "@pixforge/shared";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import {
  createIdempotencyHooks,
  type IdempotencyStore,
} from "../../middlewares/idempotency.js";
import type { RealtimeEventBus } from "../../realtime/eventBus.js";
import { createChargesService, type ChargesService } from "./charges.service.js";

const chargeIdParamsSchema = z.object({
  id: z.string().uuid("Charge id must be a valid UUID"),
});

export interface ChargesRoutesOptions {
  chargesService?: ChargesService;
  idempotencyStore?: IdempotencyStore;
  eventBus?: RealtimeEventBus;
  requireIdempotencyKey?: boolean;
}

export async function registerChargesRoutes(
  app: FastifyInstance,
  options: ChargesRoutesOptions = {}
): Promise<void> {
  const service =
    options.chargesService ?? createChargesService(undefined, undefined, options.eventBus);
  const idempotency = createIdempotencyHooks({
    store: options.idempotencyStore,
    required: options.requireIdempotencyKey ?? false,
  });

  app.post(
    "/v1/charges",
    {
      preHandler: [idempotency.preHandler],
      onSend: [idempotency.onSend],
    },
    async (request, reply) => {
      const input = createChargeSchema.parse(request.body);
      const charge = await service.createCharge(request.workspaceId, input);
      return reply.status(201).send(charge);
    }
  );

  app.get("/v1/charges", async (request, reply) => {
    const query = listChargesQuerySchema.parse(request.query);
    const result = await service.listCharges(request.workspaceId, query);
    return reply.status(200).send(result);
  });

  app.get("/v1/charges/:id", async (request, reply) => {
    const { id } = chargeIdParamsSchema.parse(request.params);
    const charge = await service.getChargeById(request.workspaceId, id);
    return reply.status(200).send(charge);
  });

  app.post("/v1/sandbox/charges/:id/pay", async (request, reply) => {
    const { id } = chargeIdParamsSchema.parse(request.params);
    const charge = await service.simulatePayCharge(request.workspaceId, id);
    return reply.status(200).send(charge);
  });
}
