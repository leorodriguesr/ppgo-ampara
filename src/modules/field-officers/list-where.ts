export function fieldOfficerListWhere(q?: string) {
  const term = q?.trim();
  return {
    removedAt: null,
    ...(term
      ? {
          OR: [
            { fullName: { contains: term, mode: "insensitive" as const } },
            { phone: { contains: term, mode: "insensitive" as const } },
          ],
        }
      : {}),
  };
}
