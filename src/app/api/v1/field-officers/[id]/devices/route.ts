import { jsonError, jsonOk, requireApiSession } from "@/lib/api";
import { listFieldOfficerDevicesService } from "@/services/field-officer-pairing";

type RouteContext = {
  params: Promise<{ id: string }>;
};

export async function GET(_request: Request, context: RouteContext) {
  try {
    await requireApiSession();
    const { id } = await context.params;
    const result = await listFieldOfficerDevicesService(id);
    return jsonOk(result);
  } catch (error) {
    return jsonError(error);
  }
}
