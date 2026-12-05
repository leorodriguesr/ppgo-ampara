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
