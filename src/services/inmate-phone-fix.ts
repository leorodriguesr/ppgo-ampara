import { INMATE_FIX_WINDOW_MS } from "@/services/inmate-fix";

/** Folga para o relógio do banco ficar um pouco à frente do processo. */
const FUTURE_SKEW_MS = 60_000;

export type InmatePhoneFix = {
  latitude: number;
  longitude: number;
  recordedAt: Date;
};

/**
 * Ponto do celular que substitui o Guardião.
 * Vale enquanto o servidor recebeu a coordenada nos últimos 90 segundos.
 */
export function freshInmatePhoneFix(input: {
  now: Date;
  latitude: number | null;
  longitude: number | null;
  recordedAt: Date | null;
  receivedAt: Date | null;
  gpsOffAt: Date | null;
}): InmatePhoneFix | null {
  if (input.gpsOffAt) return null;
  if (
    input.latitude == null ||
    input.longitude == null ||
    !Number.isFinite(input.latitude) ||
    !Number.isFinite(input.longitude)
  ) {
    return null;
  }

  const stamp = input.receivedAt ?? input.recordedAt;
  if (!stamp) return null;
  const age = input.now.getTime() - stamp.getTime();
  if (!Number.isFinite(age) || age < -FUTURE_SKEW_MS || age > INMATE_FIX_WINDOW_MS) {
    return null;
  }

  return {
    latitude: input.latitude,
    longitude: input.longitude,
    recordedAt: input.receivedAt ?? stamp,
  };
}

/** Preso pareado no aplicativo não usa o Guardião. Sem ponto fresco, a consulta espera o celular. */
export function realInmateLookupSource(
  phone: {
    latitude: number | null;
    longitude: number | null;
    recordedAt: Date | null;
    receivedAt: Date | null;
    gpsOffAt: Date | null;
  } | null,
  now: Date,
) {
  if (!phone) return "guardiao" as const;
  return freshInmatePhoneFix({ now, ...phone })
    ? ("phone" as const)
    : ("phone-unavailable" as const);
}
