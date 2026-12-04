// Registers a route from the @fena/shared endpoint registry: method and path come from the
// contract, and headers, params, query and body are validated with its Zod schemas, so the API
// cannot drift from what the web app and the OpenAPI document say.
import {
  type EndpointDefinition,
  type EndpointName,
  type Endpoints,
  endpoints,
} from '@fena/shared';
import { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import { type z } from 'zod';
import { AppError } from '../errors.js';

type Out<S> = S extends z.ZodType ? z.output<S> : undefined;
type Part<N extends EndpointName, K extends string> =
  Endpoints[N] extends Record<K, infer S> ? Out<S> : undefined;

export interface RouteInput<N extends EndpointName> {
  headers: Part<N, 'headers'>;
  params: Part<N, 'params'>;
  query: Part<N, 'query'>;
  body: Part<N, 'body'>;
  request: FastifyRequest;
  reply: FastifyReply;
}

type SuccessBody<N extends EndpointName> = {
  [S in keyof Endpoints[N]['responses']]: Out<Endpoints[N]['responses'][S]>;
}[keyof Endpoints[N]['responses']];

export interface RouteResult<N extends EndpointName> {
  /** One of the endpoint's success statuses (see the registry). */
  status: number;
  body: SuccessBody<N>;
  headers?: Record<string, string>;
}

function validate(where: string, schema: z.ZodType | undefined, value: unknown): unknown {
  if (!schema) return undefined;
  const result = schema.safeParse(value ?? {});
  if (result.success) return result.data;
  throw AppError.detailed('VALIDATION_ERROR', `Invalid request ${where}`, {
    issues: result.error.issues.map((issue) => ({
      path: [where, ...issue.path.map((p) => (typeof p === 'symbol' ? String(p) : p))],
      message: issue.message,
    })),
  });
}

export function route<N extends EndpointName>(
  app: FastifyInstance,
  name: N,
  handler: (input: RouteInput<N>) => Promise<RouteResult<N>> | RouteResult<N>,
): void {
  const def = endpoints[name] as EndpointDefinition;
  app.route({
    method: def.method,
    url: def.path,
    handler: async (request, reply) => {
      const input = {
        headers: validate('headers', def.headers, request.headers),
        params: validate('params', def.params, request.params),
        query: validate('query', def.query, request.query),
        body: validate('body', def.body, request.body),
        request,
        reply,
      } as RouteInput<N>;
      const result = await handler(input);
      if (result.headers) void reply.headers(result.headers);
      return reply.status(Number(result.status)).send(result.body);
    },
  });
}
