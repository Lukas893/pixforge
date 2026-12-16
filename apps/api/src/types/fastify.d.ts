import "fastify";

export interface AuthenticatedApiKey {
  id: string;
  workspaceId: string;
  name: string;
  keyPrefix: string;
  rateLimitRpm: number;
}

export interface IdempotencyRequestContext {
  recordId: string;
  workspaceId: string;
  key: string;
  requestHash: string;
  replayed: boolean;
}

declare module "fastify" {
  interface FastifyRequest {
    workspaceId: string;
    apiKey: AuthenticatedApiKey;
    idempotencyContext?: IdempotencyRequestContext;
  }
}
