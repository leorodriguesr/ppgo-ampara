export const fieldRouteConfig = {
  /** Deslocamento do policial, ou troca de destino, para uma rota nova. */
  minMoveMeters: 150,
  /** A pessoa escolhida (vítima ou agressor) muda de lugar. */
  destinationMoveMeters: 25,
  minIntervalSeconds: 60,
  /** Nova consulta quando o destino escolhido já andou, sem esperar o minuto inteiro. */
  destinationIntervalSeconds: 15,
} as const;

export const GOOGLE_ROUTES_URL =
  "https://routes.googleapis.com/directions/v2:computeRoutes";

export const GOOGLE_ROUTES_FIELD_MASK =
  "routes.distanceMeters,routes.duration,routes.polyline.encodedPolyline";
