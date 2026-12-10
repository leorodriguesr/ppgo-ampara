import { jsonError, jsonOk, requireApiSession } from "@/lib/api";
import { listInmateDevicesService } from "@/services/inmate-pairing";

type RouteContext = {
  params: Promise<{ id: string }>;
};

export async function GET(_request: Request, context: RouteContext) {
  try {
    await requireApiSession();
    const { id } = await context.params;
    const result = await listInmateDevicesService(id);
    return jsonOk(result);
  } catch (error) {
    return jsonError(error);
  }
}
