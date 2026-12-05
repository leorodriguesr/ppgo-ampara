import type { Prisma } from "@/generated/prisma/client";

import { prisma } from "@/lib/prisma";
import type { CreateAuditLogInput } from "@/repositories/audit-log.repository";
import { createAuditLog } from "@/repositories/audit-log.repository";

/**
 * Utilitário de auditoria (ETAPA 1).
 * Pronto para uso nas próximas etapas — ainda não acoplado aos fluxos de negócio.
 */
export async function writeAuditLog(
  input: CreateAuditLogInput,
  db: Prisma.TransactionClient | typeof prisma = prisma,
) {
  try {
    return await createAuditLog(input, db);
  } catch (error) {
    // Auditoria não deve derrubar a operação principal.
    console.error("[audit] failed to write audit log", {
      action: input.action,
      entityType: input.entityType,
      entityId: input.entityId,
      error,
    });
    return null;
  }
}
