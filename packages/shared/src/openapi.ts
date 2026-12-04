// OpenAPI 3.1 generated from the Zod schemas and the endpoint registry (no hand-written spec).
// `pnpm --filter @fena/shared openapi` writes packages/shared/openapi.json; a unit test fails when
// that file is out of date. JSON Schema 2020-12 (Zod's default target) is what OpenAPI 3.1 uses.
import { z } from 'zod';
import { ApiErrorResponseSchema } from './api/error-body.js';
import { endpoints, type EndpointDefinition } from './endpoints.js';
import { ERROR_HTTP_STATUS, type ErrorCode } from './errors.js';

type JsonObject = Record<string, unknown>;

const COMPONENT_PREFIX = '#/components/schemas/';
/** Errors any endpoint may return, besides the ones it lists. */
const COMMON_ERRORS: readonly ErrorCode[] = [
  'RATE_LIMITED',
  'INTERNAL_ERROR',
  'SERVICE_UNAVAILABLE',
];

function componentId(schema: z.ZodType): string | undefined {
  const meta = z.globalRegistry.get(schema);
  return typeof meta?.id === 'string' ? meta.id : undefined;
}

/**
 * Removes `$id`, `$schema` and `$defs`, and points `#/$defs/X` refs at `#/components/schemas/X`
 * (every named schema is already a component).
 */
function clean(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(clean);
  if (value !== null && typeof value === 'object') {
    const out: JsonObject = {};
    for (const [key, inner] of Object.entries(value)) {
      if (key === '$id' || key === '$schema' || key === '$defs') continue;
      out[key] =
        key === '$ref' && typeof inner === 'string'
          ? inner.replace('#/$defs/', COMPONENT_PREFIX)
          : clean(inner);
    }
    return out;
  }
  return value;
}

/** A schema as a $ref when it is a named component, inline otherwise. */
function schemaRef(schema: z.ZodType, io: 'input' | 'output'): JsonObject {
  const id = componentId(schema);
  if (id) return { $ref: `${COMPONENT_PREFIX}${id}` };
  return clean(z.toJSONSchema(schema, { io, unrepresentable: 'any' })) as JsonObject;
}

function isOptional(schema: z.ZodType): boolean {
  return schema.safeParse(undefined).success;
}

function parameters(def: EndpointDefinition): JsonObject[] {
  const out: JsonObject[] = [];
  const add = (where: 'path' | 'query' | 'header', shape: z.ZodObject | undefined) => {
    if (!shape) return;
    const props: Record<string, z.ZodType> = shape.shape;
    for (const [name, prop] of Object.entries(props)) {
      const description = z.globalRegistry.get(prop)?.description;
      out.push({
        name: where === 'header' ? headerDisplayName(name) : name,
        in: where,
        required: where === 'path' || !isOptional(prop),
        schema: schemaRef(prop, 'output'),
        ...(description ? { description } : {}),
      });
    }
  };
  add('path', def.params);
  add('query', def.query);
  add('header', def.headers);
  return out;
}

const HEADER_NAMES: Record<string, string> = {
  'x-customer-email': 'X-Customer-Email',
  'idempotency-key': 'Idempotency-Key',
  'x-internal-token': 'X-Internal-Token',
  'fena-signature': 'Fena-Signature',
};
function headerDisplayName(name: string): string {
  return HEADER_NAMES[name] ?? name;
}

function responses(def: EndpointDefinition): JsonObject {
  const out: JsonObject = {};
  for (const [status, schema] of Object.entries(def.responses)) {
    out[status] = schema
      ? {
          description: 'Success',
          content: { 'application/json': { schema: schemaRef(schema, 'output') } },
        }
      : { description: 'Success, no body' };
  }
  const byStatus = new Map<number, ErrorCode[]>();
  for (const code of [...def.errors, ...COMMON_ERRORS]) {
    const status = ERROR_HTTP_STATUS[code];
    byStatus.set(status, [...(byStatus.get(status) ?? []), code]);
  }
  for (const [status, codes] of [...byStatus].sort(([a], [b]) => a - b)) {
    if (String(status) in out) continue;
    out[String(status)] = {
      description: `Error: ${codes.join(', ')}`,
      content: { 'application/json': { schema: { $ref: `${COMPONENT_PREFIX}ApiErrorResponse` } } },
    };
  }
  return out;
}

export interface OpenApiOptions {
  /** Server URL shown in the document (default http://localhost:3000). */
  serverUrl?: string;
}

/** Builds the OpenAPI 3.1 document for every endpoint in the registry. */
export function buildOpenApiDocument(options: OpenApiOptions = {}): JsonObject {
  // Make sure the error envelope is registered even if no endpoint references it directly.
  void ApiErrorResponseSchema;
  const components = z.toJSONSchema(z.globalRegistry, {
    io: 'input',
    unrepresentable: 'any',
    uri: (id) => `${COMPONENT_PREFIX}${id}`,
  });

  const paths: Record<string, JsonObject> = {};
  for (const def of Object.values(endpoints) as EndpointDefinition[]) {
    const path = def.path.replace(/:([A-Za-z0-9_]+)/g, '{$1}');
    const operation: JsonObject = {
      operationId: def.operationId,
      summary: def.summary,
      tags: [def.tag],
      parameters: parameters(def),
      responses: responses(def),
    };
    if (def.body) {
      operation.requestBody = {
        required: !isOptional(def.body),
        content: { 'application/json': { schema: schemaRef(def.body, 'input') } },
      };
    }
    paths[path] = { ...paths[path], [def.method.toLowerCase()]: operation };
  }

  return {
    openapi: '3.1.0',
    info: {
      title: 'Fena Orders API',
      version: '1.0.0',
      description:
        'Generated from the Zod schemas in @fena/shared. Money is integer minor units. The customer email travels in the body or the X-Customer-Email header, never in a URL. Every error body is { error: { code, message, requestId, details? } }.',
    },
    servers: [{ url: options.serverUrl ?? 'http://localhost:3000' }],
    paths,
    components: { schemas: clean(components.schemas) },
  };
}
