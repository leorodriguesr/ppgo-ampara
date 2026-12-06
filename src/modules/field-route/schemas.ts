import { z } from "zod";

export const fieldRouteBodySchema = z.object({
  publicId: z.string().trim().min(1),
  destination: z.enum(["victim", "inmate"]),
  commit: z.boolean().optional().default(false),
  offRoute: z.boolean().optional().default(false),
  heading: z.number().min(0).max(360).optional(),
  origin: z
    .object({
      latitude: z.number().gte(-90).lte(90),
      longitude: z.number().gte(-180).lte(180),
      accuracyMeters: z.number().positive(),
    })
    .optional(),
});

export const fieldRouteReleaseSchema = z.object({
  reason: z.enum(["cancelou", "saiu"]).default("saiu"),
});
