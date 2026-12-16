import type { FastifyInstance } from "fastify";
import {
  createIpRateLimitHook,
  type IpRateLimitOptions,
} from "../../middlewares/rateLimit.js";
import { createDemoService, type DemoService } from "./demo.service.js";

export interface RegisterDemoRoutesOptions {
  demoService?: DemoService;
  ipRateLimit?: IpRateLimitOptions;
}

export async function registerDemoRoutes(
  app: FastifyInstance,
  options: RegisterDemoRoutesOptions = {}
): Promise<void> {
  const service = options.demoService ?? createDemoService();
  const ipRateLimit = createIpRateLimitHook({
    limitRpm: 10,
    keyPrefix: "pixforge:ratelimit:demo-session",
    ...options.ipRateLimit,
  });

  app.post(
    "/v1/demo/session",
    {
      preHandler: [ipRateLimit],
    },
    async (_request, reply) => {
      const session = await service.createDemoSession();
      return reply.status(201).send(session);
    }
  );
}
