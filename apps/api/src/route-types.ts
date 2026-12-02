// The types a route handler is written against. They live apart from app.ts
// so handlers can import them without importing the app (which imports the
// handlers).
import type { FastifyReply, FastifyRequest } from 'fastify';

import type { HandlerResult } from './ports.js';
import type { RouteSpec } from './routes.js';

/**
 * The request context the handlers receive.
 */
export interface RequestContext {
  /** The caller. */
  readonly login: string;
  /** How the caller authenticated. */
  readonly via: 'session' | 'token';
  /** The request id. */
  readonly requestId: string;
  /** The route's path parameters. */
  readonly params: Readonly<Record<string, string>>;
  /** The validated body, for the routes that take one. */
  readonly body: unknown;
  /** The query parameters. */
  readonly query: Readonly<Record<string, unknown>>;
  /** The raw request, for the SSE route. */
  readonly request: FastifyRequest;
  /** The reply, for the SSE route. */
  readonly reply: FastifyReply;
}

/**
 * A route handler.
 */
export type RouteHandler = (
  ctx: RequestContext,
) => Promise<HandlerResult<unknown>> | HandlerResult<unknown>;

/**
 * The registered route, with its handler.
 */
export interface RegisteredRoute extends RouteSpec {
  readonly handler: RouteHandler;
}
