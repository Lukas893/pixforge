import type { ApiErrorBody } from "@pixforge/shared";
import type { FastifyError, FastifyInstance } from "fastify";
import { ZodError } from "zod";

export class AppError extends Error {
  public readonly statusCode: number;
  public readonly code: string;
  public readonly details?: unknown;
  public readonly isOperational = true;

  constructor(statusCode: number, code: string, message: string, details?: unknown) {
    super(message);
    this.name = "AppError";
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
    Error.captureStackTrace?.(this, AppError);
  }

  static badRequest(code: string, message: string, details?: unknown): AppError {
    return new AppError(400, code, message, details);
  }

  static unauthorized(code = "UNAUTHORIZED", message = "Authentication required"): AppError {
    return new AppError(401, code, message);
  }

  static forbidden(code = "FORBIDDEN", message = "Access denied"): AppError {
    return new AppError(403, code, message);
  }

  static notFound(code = "NOT_FOUND", message = "Resource not found"): AppError {
    return new AppError(404, code, message);
  }

  static conflict(code: string, message: string, details?: unknown): AppError {
    return new AppError(409, code, message, details);
  }

  static tooManyRequests(
    code = "RATE_LIMIT_EXCEEDED",
    message = "Too many requests",
    details?: unknown
  ): AppError {
    return new AppError(429, code, message, details);
  }

  static serviceUnavailable(
    code = "SERVICE_UNAVAILABLE",
    message = "Service temporarily unavailable"
  ): AppError {
    return new AppError(503, code, message);
  }
}

export function buildErrorBody(
  code: string,
  message: string,
  details?: unknown
): ApiErrorBody {
  return {
    error: {
      code,
      message,
      ...(details !== undefined ? { details } : {}),
    },
  };
}

export function registerErrorHandlers(app: FastifyInstance): void {
  app.setNotFoundHandler((request, reply) => {
    return reply
      .status(404)
      .send(
        buildErrorBody(
          "ROUTE_NOT_FOUND",
          `Route ${request.method} ${request.url} not found`
        )
      );
  });

  app.setErrorHandler((error: unknown, request, reply) => {
    if (error instanceof AppError) {
      return reply
        .status(error.statusCode)
        .send(buildErrorBody(error.code, error.message, error.details));
    }

    if (error instanceof ZodError) {
      return reply
        .status(400)
        .send(
          buildErrorBody("VALIDATION_ERROR", "Request validation failed", {
            fieldErrors: error.flatten().fieldErrors,
            formErrors: error.flatten().formErrors,
          })
        );
    }

    const fastifyErr = error as Partial<FastifyError>;
    if (
      typeof fastifyErr?.statusCode === "number" &&
      fastifyErr.statusCode >= 400 &&
      fastifyErr.statusCode < 500
    ) {
      return reply
        .status(fastifyErr.statusCode)
        .send(
          buildErrorBody(
            fastifyErr.code ?? "BAD_REQUEST",
            fastifyErr.message ?? "Bad request"
          )
        );
    }

    request.log.error({ err: error }, "Unhandled server error");
    return reply
      .status(500)
      .send(
        buildErrorBody(
          "INTERNAL_SERVER_ERROR",
          "An unexpected internal error occurred"
        )
      );
  });
}
