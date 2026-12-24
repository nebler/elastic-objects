// Copied from demo/dashboard/src/world.ts (same outlines as the live dashboard).
// Very coarse hand-drawn continent outlines in [lon, lat], plus an
// equirectangular projection and a dot-grid land renderer. No tiles, no deps.

export type LonLat = [number, number];

export const LON0 = -138;
export const LON1 = 166;
export const LAT0 = 72; // top
export const LAT1 = -50; // bottom
export const K = 3; // px per degree
export const W = (LON1 - LON0) * K;
export const H = (LAT0 - LAT1) * K;

export const project = ([lon, lat]: LonLat): [number, number] => [(lon - LON0) * K, (LAT0 - lat) * K];

const NA: LonLat[] = [
  [-166, 68], [-156, 71], [-140, 70], [-128, 70], [-115, 68], [-95, 72], [-82, 70], [-78, 62], [-65, 60],
  [-56, 52], [-66, 45], [-70, 42], [-76, 35], [-81, 31], [-80, 25], [-83, 29], [-90, 29], [-97, 26],
  [-97, 21], [-92, 18], [-87, 21], [-88, 15], [-83, 10], [-78, 8], [-80, 9], [-86, 12], [-92, 14],
  [-105, 20], [-110, 24], [-112, 30], [-117, 32], [-121, 35], [-124, 40], [-124, 48], [-130, 54],
  [-140, 60], [-150, 60], [-158, 57], [-165, 60],
];
const HUDSON: LonLat[] = [[-95, 60], [-85, 55], [-80, 52], [-78, 58], [-88, 64], [-94, 63]];
const GREENLAND: LonLat[] = [[-55, 60], [-45, 60], [-20, 70], [-18, 77], [-30, 83], [-60, 82], [-72, 78], [-60, 70]];
const SA: LonLat[] = [
  [-80, 9], [-75, 11], [-62, 11], [-52, 5], [-35, -5], [-38, -13], [-41, -22], [-48, -26], [-58, -35],
  [-63, -40], [-66, -48], [-70, -55], [-74, -50], [-73, -40], [-71, -30], [-70, -18], [-76, -14],
  [-81, -5], [-80, 0], [-78, 8],
];
const EURASIA: LonLat[] = [
  [-10, 36], [-9, 43], [-2, 44], [-4, 48], [2, 51], [8, 54], [10, 57], [5, 58], [5, 62], [14, 67],
  [20, 70], [30, 71], [40, 67], [45, 68], [60, 70], [70, 73], [80, 73], [100, 78], [115, 73], [130, 72],
  [140, 72], [160, 70], [170, 70], [180, 68], [180, 65], [172, 62], [163, 60], [160, 53], [156, 51],
  [155, 57], [143, 59], [137, 54], [140, 48], [132, 43], [129, 35], [126, 37], [122, 40], [121, 32],
  [119, 25], [110, 21], [108, 16], [109, 11], [105, 9], [103, 1], [100, 5], [98, 9], [98, 16], [94, 18],
  [90, 22], [86, 20], [80, 15], [77, 8], [73, 16], [72, 21], [67, 25], [60, 25], [57, 26], [56, 24],
  [59, 22], [52, 16], [45, 13], [43, 13], [39, 21], [35, 28], [34, 31], [36, 36], [30, 36], [27, 37],
  [26, 40], [23, 40], [22, 37], [20, 40], [19, 42], [16, 41], [18, 40], [15, 38], [12, 42], [10, 44],
  [7, 43], [3, 43], [0, 39], [-6, 36],
];
const BALTIC: LonLat[] = [[12, 54], [20, 55], [22, 58], [28, 60], [24, 65], [18, 62], [16, 57]];
const BLACK_CASPIAN: LonLat[] = [[28, 42], [34, 45], [40, 43], [47, 45], [53, 42], [50, 37], [44, 40], [36, 41]];
const AFRICA: LonLat[] = [
  [-17, 21], [-17, 15], [-12, 8], [-8, 4], [-2, 5], [5, 4], [9, 4], [10, 0], [12, -6], [14, -12],
  [12, -17], [15, -27], [18, -34], [25, -34], [32, -29], [35, -24], [40, -16], [40, -10], [39, -4],
  [44, 2], [51, 11], [43, 12], [37, 20], [32, 31], [20, 32], [10, 34], [10, 37], [0, 36], [-6, 35],
  [-10, 30],
];
const ARABIA_GAP: LonLat[] = [[33, 28], [38, 20], [43, 13], [40, 13], [35, 22]];
const BRITAIN: LonLat[] = [[-5, 50], [1, 51], [1, 53], [-2, 56], [-3, 58], [-6, 58], [-5, 55], [-3, 54]];
const IRELAND: LonLat[] = [[-10, 52], [-6, 52], [-6, 55], [-9, 55]];
const ICELAND: LonLat[] = [[-24, 64], [-14, 64], [-14, 66], [-22, 66.5]];
const JAPAN: LonLat[] = [
  [130, 31], [132, 34], [135, 34], [140, 35], [141, 38], [142, 41], [141, 45], [144, 44], [140, 41],
  [139, 38], [137, 37], [133, 35], [130, 33],
];
const AUSTRALIA: LonLat[] = [
  [114, -22], [114, -34], [118, -35], [124, -33], [131, -31], [136, -35], [140, -38], [147, -39],
  [150, -37], [153, -29], [153, -25], [146, -19], [142, -11], [136, -12], [132, -11], [126, -14], [122, -18],
];
const SUMATRA: LonLat[] = [[95, 5], [98, 4], [106, -6], [104, -5]];
const JAVA: LonLat[] = [[105, -6], [114, -7], [114, -8.5], [106, -7.5]];
const BORNEO: LonLat[] = [[109, 1], [117, 7], [119, 1], [116, -4], [110, -3]];
const NEW_GUINEA: LonLat[] = [[131, -1], [141, -3], [150, -10], [141, -9], [132, -4]];
const MADAGASCAR: LonLat[] = [[44, -25], [47, -25], [50, -15], [49, -12], [44, -17]];
const NZ: LonLat[] = [[172, -34], [178, -38], [174, -42], [167, -46], [171, -41]];
const PHILIPPINES: LonLat[] = [[120, 18], [122, 18], [126, 7], [122, 7]];
const SRI_LANKA: LonLat[] = [[80, 6], [82, 7], [81, 9.5], [79.8, 9]];
const TAIWAN: LonLat[] = [[120, 22], [122, 25], [121.5, 25.3], [120, 23]];
const CUBA: LonLat[] = [[-85, 22], [-80, 23], [-74, 20], [-78, 20]];

const LAND = [NA, GREENLAND, SA, EURASIA, AFRICA, BRITAIN, IRELAND, ICELAND, JAPAN, AUSTRALIA, SUMATRA, JAVA, BORNEO,
  NEW_GUINEA, MADAGASCAR, NZ, PHILIPPINES, SRI_LANKA, TAIWAN, CUBA];
const WATER = [HUDSON, BALTIC, BLACK_CASPIAN, ARABIA_GAP];

function inside([x, y]: LonLat, poly: LonLat[]): boolean {
  let c = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i];
    const [xj, yj] = poly[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) c = !c;
  }
  return c;
}

/** Single SVG path of small dots on a lon/lat grid wherever there is land. */
export function landDotsPath(step = 2, r = 1.2): string {
  let d = "";
  for (let lat = LAT0 - step / 2; lat > LAT1; lat -= step) {
    for (let lon = LON0 + step / 2; lon < LON1; lon += step) {
      const p: LonLat = [lon, lat];
      if (!LAND.some((poly) => inside(p, poly)) || WATER.some((poly) => inside(p, poly))) continue;
      const [x, y] = project(p);
      d += `M${(x - r).toFixed(1)},${y.toFixed(1)}a${r},${r} 0 1,0 ${2 * r},0a${r},${r} 0 1,0 ${-2 * r},0`;
    }
  }
  return d;
}

/** Faint graticule lines every 30 degrees. */
export function graticulePath(): string {
  let d = "";
  for (let lon = -120; lon <= 150; lon += 30) {
    const [x] = project([lon, 0]);
    d += `M${x},0V${H}`;
  }
  for (let lat = -30; lat <= 60; lat += 30) {
    const [, y] = project([0, lat]);
    d += `M0,${y}H${W}`;
  }
  return d;
}

/** Land sample points as [lon, lat] on a regular grid (used by the globe). Added for the docs site. */
export function landPoints(step = 3): LonLat[] {
  const out: LonLat[] = [];
  for (let lat = 80 - step / 2; lat > -58; lat -= step) {
    const dl = step / Math.max(0.35, Math.cos((lat * Math.PI) / 180));
    for (let lon = -180 + dl / 2; lon < 180; lon += dl) {
      const p: LonLat = [lon, lat];
      if (!LAND.some((poly) => inside(p, poly)) || WATER.some((poly) => inside(p, poly))) continue;
      out.push([Math.round(lon * 10) / 10, Math.round(lat * 10) / 10]);
    }
  }
  return out;
}
