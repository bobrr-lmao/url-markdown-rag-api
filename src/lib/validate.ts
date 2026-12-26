import type { Context } from "hono";
import type { z } from "zod";
import type { AppEnv } from "../types";
import { ApiError } from "../lib/errors";

export async function parseJsonBody<T extends z.ZodTypeAny>(
  c: Context<AppEnv>,
  schema: T,
): Promise<z.infer<T>> {
  let raw: unknown;
  try {
    const cachedText = c.get("rawBodyText");
    if (cachedText !== undefined) {
      raw = JSON.parse(cachedText);
    } else {
      raw = await c.req.json();
    }
  } catch {
    throw new ApiError(400, "INVALID_JSON", "Request body must be valid JSON.");
  }

  const result = schema.safeParse(raw);
  if (!result.success) {
    throw new ApiError(
      400,
      "VALIDATION_ERROR",
      "Request payload validation failed.",
      result.error.issues.map((issue) => ({
        path: issue.path.join("."),
        message: issue.message,
      })),
    );
  }

  return result.data;
}
