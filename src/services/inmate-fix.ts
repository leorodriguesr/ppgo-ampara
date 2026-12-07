/** Mesma janela de OFFICER_CURRENT_WINDOW_MS e SUPPORT_CURRENT_MS. */
export const INMATE_FIX_WINDOW_MS = 90_000;

export type InmateSourceFix = {
  latitude: number;
  longitude: number;
  recordedAt: Date;
};

export type CurrentInmateFix = InmateSourceFix & {
  source: "victim" | "officer";
};

export function inmateFixIsFresh(recordedAt: Date, now: Date) {
  const age = now.getTime() - recordedAt.getTime();
  return Number.isFinite(age) && age >= 0 && age <= INMATE_FIX_WINDOW_MS;
}

/** Candidata da vítima só com consulta OK e coordenada gravada no encaixe da medida. */
export function victimInmateCandidate(input: {
  lookupStatus: string;
  latitude: number | null;
  longitude: number | null;
  recordedAt: Date | null;
}): InmateSourceFix | null {
  if (input.lookupStatus !== "OK") return null;
  if (
    input.latitude == null ||
    input.longitude == null ||
    input.recordedAt == null ||
    !Number.isFinite(input.latitude) ||
    !Number.isFinite(input.longitude)
  ) {
    return null;
  }
  return {
    latitude: input.latitude,
    longitude: input.longitude,
    recordedAt: input.recordedAt,
  };
}

/**
 * Posição que alimenta mapa e rota.
 * Fora de 90 segundos nenhuma das duas entra. Empate fica com a vítima.
 */
export function selectCurrentInmateFix(input: {
  now: Date;
  victim: InmateSourceFix | null;
  officer: InmateSourceFix | null;
}): CurrentInmateFix | null {
  const victim =
    input.victim && inmateFixIsFresh(input.victim.recordedAt, input.now)
      ? input.victim
      : null;
  const officer =
    input.officer && inmateFixIsFresh(input.officer.recordedAt, input.now)
      ? input.officer
      : null;
  if (victim && officer) {
    if (officer.recordedAt.getTime() > victim.recordedAt.getTime()) {
      return { ...officer, source: "officer" };
    }
    return { ...victim, source: "victim" };
  }
  if (victim) return { ...victim, source: "victim" };
  if (officer) return { ...officer, source: "officer" };
  return null;
}

/** Consulta o Guardião de novo só sem posição válida da vítima e do policial. */
export function shouldLookupInmateFromOfficer(input: {
  routeMatchesOrder: boolean;
  targetsInmate: boolean;
  now: Date;
  victim: InmateSourceFix | null;
  officer: InmateSourceFix | null;
}) {
  if (!input.routeMatchesOrder || !input.targetsInmate) return false;
  return selectCurrentInmateFix(input) == null;
}
