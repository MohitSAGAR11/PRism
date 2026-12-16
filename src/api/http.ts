import type { Context } from "hono";
import type { z } from "zod";

/** Response and body helpers shared by the settings routes. */

export type ApiCode =
  | "invalid_request"
  | "forbidden"
  | "not_found"
  | "conflict"
  | "rate_limited"
  | "unsupported_media"
  | "model_error"
  | "internal";

type FailStatus = 400 | 403 | 404 | 409 | 415 | 422 | 429 | 500;

export function fail(
  c: Context,
  status: FailStatus,
  code: ApiCode,
  message: string,
  extra: Record<string, unknown> = {},
): Response {
  return c.json({ error: { code, message, ...extra } }, status);
}

export type Body<T> = { ok: true; value: T } | { ok: false; message: string };

export async function parseJson<T extends z.ZodTypeAny>(c: Context, schema: T): Promise<Body<z.infer<T>>> {
  let raw: unknown;
  try {
    raw = await c.req.json();
  } catch {
    return { ok: false, message: "Body must be JSON." };
  }
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    return { ok: false, message: parsed.error.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`).join("; ") };
  }
  return { ok: true, value: parsed.data };
}
