import { z } from "zod";

export const fieldRouteBodySchema = z.object({
  publicId: z.string().trim().min(1),
  destination: z.enum(["victim", "inmate"]),
  commit: z.boolean().optional().default(false),
});

export const fieldRouteReleaseSchema = z.object({
  reason: z.enum(["cancelou", "saiu"]).default("saiu"),
});
