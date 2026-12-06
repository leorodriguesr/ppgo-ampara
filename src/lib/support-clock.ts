export const SUPPORT_CURRENT_MS = 90_000;

export function supportPositionIsStale(
  recordedAt: string | Date | undefined,
  now: number,
) {
  if (!recordedAt) return false;
  const at = new Date(recordedAt).getTime();
  if (!Number.isFinite(at)) return false;
  return now - at > SUPPORT_CURRENT_MS;
}

export function supportStoredLabel(
  title: string,
  recordedAt: string | Date | undefined,
) {
  if (!recordedAt) return title;
  const at = new Date(recordedAt);
  if (!Number.isFinite(at.getTime())) return title;
  const time = new Intl.DateTimeFormat("pt-BR", {
    timeZone: "America/Sao_Paulo",
    hour: "2-digit",
    minute: "2-digit",
  }).format(at);
  return `${title} · ${time}`;
}

export function supportRecordedLabel(
  title: string,
  recordedAt: string | Date | undefined,
  now: number,
) {
  if (!recordedAt) return title;
  const at = new Date(recordedAt);
  if (!Number.isFinite(at.getTime())) return title;
  const time = new Intl.DateTimeFormat("pt-BR", {
    timeZone: "America/Sao_Paulo",
    hour: "2-digit",
    minute: "2-digit",
  }).format(at);
  return supportPositionIsStale(recordedAt, now)
    ? `${title} · posição desatualizada às ${time}`
    : `${title} · ${time}`;
}

export function supportInmateDrawing(pointCount: number) {
  return {
    line: pointCount >= 2,
    marker: pointCount >= 1,
  };
}

type TrailPoint = {
  latitude: number;
  longitude: number;
  recordedAt?: string;
};

function timedTrail(points: TrailPoint[]) {
  return points.filter((point) => Number.isFinite(Date.parse(point.recordedAt ?? "")));
}

/** Posição do policial no horário do percurso. */
export function positionAlongTrail(points: TrailPoint[], at: number | null) {
  if (points.length === 0) return null;
  if (at == null) return points[points.length - 1];
  const timed = timedTrail(points);
  if (timed.length === 0) return points[points.length - 1];
  const first = Date.parse(timed[0].recordedAt ?? "");
  if (at < first) return null;
  const last = timed[timed.length - 1];
  const lastAt = Date.parse(last.recordedAt ?? "");
  if (at >= lastAt) return last;
  let index = 0;
  while (
    index < timed.length - 1 &&
    Date.parse(timed[index + 1].recordedAt ?? "") < at
  ) {
    index += 1;
  }
  const from = timed[index];
  const to = timed[index + 1];
  const start = Date.parse(from.recordedAt ?? "");
  const end = Date.parse(to.recordedAt ?? "");
  const span = end - start;
  const t = span <= 0 ? 1 : (at - start) / span;
  return {
    latitude: from.latitude + (to.latitude - from.latitude) * t,
    longitude: from.longitude + (to.longitude - from.longitude) * t,
    recordedAt: from.recordedAt,
  };
}

/** Trecho já percorrido até o horário. O ponto atual entra no fim, para o rastro crescer. */
export function trailUntil(points: TrailPoint[], at: number | null) {
  if (points.length === 0) return [];
  if (at == null) return points;
  const timed = timedTrail(points);
  if (timed.length === 0) return points;
  const first = Date.parse(timed[0].recordedAt ?? "");
  if (at < first) return [];
  const covered = timed.filter((point) => Date.parse(point.recordedAt ?? "") <= at);
  const pose = positionAlongTrail(timed, at);
  const last = covered[covered.length - 1];
  if (
    !pose ||
    (last &&
      last.latitude === pose.latitude &&
      last.longitude === pose.longitude)
  ) {
    return covered;
  }
  return [...covered, pose];
}
