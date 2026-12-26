import { Hono } from "hono";
import { SERVICE_NAME, SERVICE_VERSION, type AppEnv } from "../types";

export function createHealthRoute() {
  const router = new Hono<AppEnv>();

  router.get("/health", (c) => {
    return c.json({
      ok: true,
      service: SERVICE_NAME,
      version: SERVICE_VERSION,
    });
  });

  return router;
}
