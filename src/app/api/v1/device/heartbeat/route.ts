import { databaseNow } from "@/lib/database-clock";
import { jsonError, jsonOk, requireDeviceAuth } from "@/lib/api";
import { heartbeatBodySchema } from "@/modules/proximity";
import { touchDeviceLastSeen } from "@/repositories/device.repository";
import { touchProtectionOrderContact } from "@/repositories/protection-order.repository";

/**
 * Heartbeat não traz coordenada: nunca mexe no lastGpsAt. Vários caminhos do app
 * enviam ao mesmo tempo, e um ciclo sem fix não pode apagar a posição aceita
 * por outro. O GPS vence sozinho pelo prazo; só "localização desligada" marca na hora.
 */
export async function POST(request: Request) {
  try {
    const device = await requireDeviceAuth(request);
    const body = heartbeatBodySchema.parse(await request.json());
    const now = await databaseNow();

    await touchDeviceLastSeen(device.id, {
      backgroundEnabled: body.backgroundEnabled,
    });
    await touchProtectionOrderContact(device.protectionOrderId, {
      lastContactAt: now,
      ...(body.gpsOff ? { gpsOffAt: now } : {}),
    });

    return jsonOk({ ok: true, serverTime: now.toISOString() });
  } catch (error) {
    return jsonError(error);
  }
}
