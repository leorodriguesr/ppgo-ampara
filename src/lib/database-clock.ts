import { prisma } from "@/lib/prisma";

/** Horário do Postgres. O relógio do nó pode divergir e recusar posição válida. */
export async function databaseNow() {
  const rows = await prisma.$queryRaw<Array<{ now: Date }>>`
    SELECT now() AS now
  `;
  const now = rows[0]?.now;
  if (now instanceof Date && !Number.isNaN(now.getTime())) return now;

  const parsed = new Date(now ?? Number.NaN);
  if (Number.isNaN(parsed.getTime())) {
    throw new Error("O banco não devolveu um horário válido");
  }
  return parsed;
}
