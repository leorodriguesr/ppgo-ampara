import { z } from "zod";

function emptyToUndefined(value: unknown) {
  if (value === "" || value === null || value === undefined) return undefined;
  return value;
}

export const fieldLocationSchema = z.object({
  latitude: z.preprocess(emptyToUndefined, z.coerce.number().gte(-90).lte(90).optional()),
  longitude: z.preprocess(
    emptyToUndefined,
    z.coerce.number().gte(-180).lte(180).optional(),
  ),
  accuracyMeters: z.preprocess(
    emptyToUndefined,
    z.coerce.number().positive().max(100_000).optional(),
  ),
  recordedAt: z.preprocess(emptyToUndefined, z.string().trim().min(1).optional()),
  gpsOff: z.boolean().optional(),
  backgroundEnabled: z.boolean().optional(),
});

export type FieldLocationBody = z.infer<typeof fieldLocationSchema>;
