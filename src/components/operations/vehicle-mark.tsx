const SIZE = 22;

export const VEHICLE_MARK = { width: SIZE, height: SIZE };

const SHIELD =
  "M6 1.2 10.6 2.7v4.6c0 2.3-1.9 4.2-4.6 5.1C3.3 11.5 1.4 9.6 1.4 7.3V2.7L6 1.2Z";

export function vehicleMarkHtml(stale = false) {
  const background = stale ? "#94A3B8" : "#0F766E";
  const ring = stale ? "0 0 0 2px #B45309" : "0 0 0 1px rgba(0,0,0,.25)";
  return `<span style="display:grid;place-items:center;width:${SIZE}px;height:${SIZE}px;border-radius:999px;background:${background};border:2px solid #fff;box-shadow:${ring}"><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 12 14" width="12" height="14" aria-hidden="true"><path fill="#fff" d="${SHIELD}"/></svg></span>`;
}

export function VehicleGlyph({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 12 14" className={className} aria-hidden>
      <path fill="currentColor" d={SHIELD} />
    </svg>
  );
}

export function paintVehicleMark(
  context: CanvasRenderingContext2D,
  x: number,
  y: number,
) {
  context.save();
  context.beginPath();
  context.arc(x, y, SIZE / 2 - 1, 0, Math.PI * 2);
  context.fillStyle = "#0F766E";
  context.fill();
  context.lineWidth = 2;
  context.strokeStyle = "#FFFFFF";
  context.stroke();
  context.translate(x - 6, y - 7);
  context.fillStyle = "#FFFFFF";
  context.beginPath();
  context.moveTo(6, 1.2);
  context.lineTo(10.6, 2.7);
  context.lineTo(10.6, 7.3);
  context.bezierCurveTo(10.6, 9.6, 8.7, 11.5, 6, 12.4);
  context.bezierCurveTo(3.3, 11.5, 1.4, 9.6, 1.4, 7.3);
  context.lineTo(1.4, 2.7);
  context.closePath();
  context.fill();
  context.restore();
}
