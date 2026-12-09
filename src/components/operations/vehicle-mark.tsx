const MAP_SIZE = 24;
const REPORT_SIZE = 30;
const PAD = 1.4;
const VB = 24 + PAD * 2;
const CAR_COLOR = "#1B2A41";
const SIREN_RED = "#EF4444";
const SIREN_BLUE = "#3B82F6";

export const VEHICLE_MARK = { width: MAP_SIZE, height: MAP_SIZE };
export const REPORT_VEHICLE_MARK = { width: REPORT_SIZE, height: REPORT_SIZE };

const CAR =
  "M22 13.5V21C22 21.5523 21.5523 22 21 22H20C19.4477 22 19 21.5523 19 21V20H5V21C5 21.5523 4.55228 22 4 22H3C2.44772 22 2 21.5523 2 21V13.5L0.757464 13.1894C0.312297 13.0781 0 12.6781 0 12.2192V11.5C0 11.2239 0.223858 11 0.5 11H2.42857L4.4805 6.21216C4.79566 5.47679 5.51874 5 6.31879 5H8V3H11V5H13V3H16V5H17.6812C18.4813 5 19.2043 5.47679 19.5195 6.21216L21.5714 11H23.5C23.7761 11 24 11.2239 24 11.5V12.2192C24 12.6781 23.6877 13.0781 23.2425 13.1894L22 13.5ZM4 15V17C4 17.5523 4.44772 18 5 18H8.24496C8.3272 18 8.40818 17.9797 8.4807 17.9409C8.72418 17.8107 8.81602 17.5078 8.68582 17.2643L8.68588 17.2643C7.87868 15.7548 6.31672 15 4 15ZM20 15C17.6833 15 16.1213 15.7548 15.3141 17.2643L15.3142 17.2643C15.184 17.5078 15.2758 17.8107 15.5193 17.9409C15.5918 17.9797 15.6728 18 15.755 18H19C19.5523 18 20 17.5523 20 17V15ZM6 7L4.54856 10.6286C4.50131 10.7467 4.47703 10.8728 4.47703 11C4.47703 11.5523 4.92475 12 5.47703 12H18.523C18.6502 12 18.7762 11.9757 18.8944 11.9285C19.4071 11.7234 19.6566 11.1414 19.4514 10.6286L18 7H6Z";

function sirenMarkup() {
  return `<rect x="7.85" y="2.85" width="3.3" height="2.15" rx="0.4" fill="${SIREN_RED}"/><rect x="12.85" y="2.85" width="3.3" height="2.15" rx="0.4" fill="${SIREN_BLUE}"/>`;
}

export function vehicleMarkHtml(stale = false) {
  const color = stale ? "#94A3B8" : CAR_COLOR;
  const edge = stale ? "#B45309" : "#FFFFFF";
  return `<span style="display:block;width:${MAP_SIZE}px;height:${MAP_SIZE}px;line-height:0;filter:drop-shadow(0 1px 1px rgba(0,0,0,.35))"><svg xmlns="http://www.w3.org/2000/svg" viewBox="${-PAD} ${-PAD} ${VB} ${VB}" width="${MAP_SIZE}" height="${MAP_SIZE}" aria-hidden="true"><path fill="${color}" stroke="${edge}" stroke-width="1.8" stroke-linejoin="round" paint-order="stroke" d="${CAR}"/>${sirenMarkup()}</svg></span>`;
}

export function VehicleGlyph({
  className,
  bodyOpacity = 0.72,
}: {
  className?: string;
  bodyOpacity?: number;
}) {
  return (
    <svg viewBox={`0 0 24 24`} className={className} aria-hidden>
      <path fill="currentColor" fillOpacity={bodyOpacity} d={CAR} />
      <rect x={7.85} y={2.85} width={3.3} height={2.15} rx={0.4} fill={SIREN_RED} />
      <rect x={12.85} y={2.85} width={3.3} height={2.15} rx={0.4} fill={SIREN_BLUE} />
    </svg>
  );
}

export function paintVehicleMark(
  context: CanvasRenderingContext2D,
  x: number,
  y: number,
) {
  const path = new Path2D(CAR);
  context.save();
  context.translate(x - REPORT_SIZE / 2, y - REPORT_SIZE / 2);
  context.scale(REPORT_SIZE / VB, REPORT_SIZE / VB);
  context.translate(PAD, PAD);
  context.lineJoin = "round";
  context.lineWidth = 1.8;
  context.strokeStyle = "#FFFFFF";
  context.stroke(path);
  context.fillStyle = CAR_COLOR;
  context.fill(path);
  context.fillStyle = SIREN_RED;
  context.beginPath();
  context.roundRect(7.85, 2.85, 3.3, 2.15, 0.4);
  context.fill();
  context.fillStyle = SIREN_BLUE;
  context.beginPath();
  context.roundRect(12.85, 2.85, 3.3, 2.15, 0.4);
  context.fill();
  context.restore();
}
