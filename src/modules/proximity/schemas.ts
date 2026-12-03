import { z } from "zod";

export const proximityCheckBodySchema = z.object({
  latitude: z.coerce
    .number()
    .min(-90, "Latitude inválida")
    .max(90, "Latitude inválida"),
  longitude: z.coerce
    .number()
    .min(-180, "Longitude inválida")
    .max(180, "Longitude inválida"),
  accuracyMeters: z.coerce.number().positive().max(10_000).optional(),
  recordedAt: z.coerce.date().optional(),
  /** Horário civil do aparelho no envio. Ausente nos aplicativos antigos. */
  deviceTime: z.coerce.date().optional(),
  /**
   * Idade da captura até o envio, em ms.
   * O significado depende de fixAgeBasis. Valor negativo não é evidência.
   */
  fixAgeMs: z.coerce
    .number()
    .min(-60 * 60 * 1000)
    .max(60 * 60 * 1000)
    .optional(),
  fixAgeUncertaintyMs: z.coerce.number().nonnegative().max(60_000).optional(),
  /** monotonic: Android. wall: iOS. Ausente nos aplicativos antigos. */
  fixAgeBasis: z.enum(["monotonic", "wall"]).optional(),
  echoServerTime: z.coerce.date().optional(),
  echoDeviceTime: z.coerce.date().optional(),
  rttMs: z.coerce.number().nonnegative().max(30 * 60 * 1000).optional(),
  appState: z.enum(["foreground", "background"]).optional(),
  deviceBrand: z.string().trim().max(80).optional(),
  deviceModel: z.string().trim().max(120).optional(),
  backgroundEnabled: z.boolean().optional(),
});

export const heartbeatBodySchema = z.object({
  gpsOk: z.boolean(),
  backgroundEnabled: z.boolean(),
  /** Localização do aparelho desligada ou permissão revogada, não só um ciclo sem fix. */
  gpsOff: z.boolean().optional(),
  deviceTime: z.coerce.date().optional(),
  echoServerTime: z.coerce.date().optional(),
  echoDeviceTime: z.coerce.date().optional(),
  rttMs: z.coerce.number().nonnegative().max(30 * 60 * 1000).optional(),
});

export const proximityTestBodySchema = z.object({
  latitude: z.coerce
    .number()
    .min(-90, "Latitude inválida")
    .max(90, "Latitude inválida"),
  longitude: z.coerce
    .number()
    .min(-180, "Longitude inválida")
    .max(180, "Longitude inválida"),
  accuracyMeters: z.coerce.number().positive().max(10_000).optional(),
});

export type ProximityCheckBody = z.infer<typeof proximityCheckBodySchema>;
export type ProximityTestBody = z.infer<typeof proximityTestBodySchema>;
