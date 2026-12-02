import { prisma } from "@/lib/prisma";

/**
 * Instante do Postgres, em milissegundos desde 1970.
 * `SELECT now()` volta como timestamptz e o adapter do Prisma troca o fuso
 * por +00. Com o banco em America/Sao_Paulo, 10:13-03 vira 10:13Z e a
 * posição da vítima parece 3 horas no futuro. O epoch não passa por isso.
 */
export async function databaseNow() {
  const rows = await prisma.$queryRaw<Array<{ epochMs: number }>>`
    SELECT (EXTRACT(EPOCH FROM now()) * 1000)::float8 AS "epochMs"
  `;
  const epochMs = Number(rows[0]?.epochMs);
  if (!Number.isFinite(epochMs)) {
    throw new Error("O banco não devolveu um horário válido");
  }
  return new Date(epochMs);
}
