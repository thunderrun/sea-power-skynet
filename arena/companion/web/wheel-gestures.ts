export interface WheelLike {
  deltaX: number;
  deltaY: number;
  deltaMode: number;
  ctrlKey?: boolean;
  metaKey?: boolean;
  shiftKey?: boolean;
  wheelDeltaY?: number;
}

export type MapWheelGesture =
  | {action: 'zoom'}
  | {action: 'pan'; dx: number; dy: number}
  | {action: 'ignore'};

export interface TimelineScrubGesture {
  handled: boolean;
  deltaSeconds: number;
}

const LINE_PIXELS = 33;
const MAP_PAN_SCALE = 0.2;
const PAN_GESTURE_GAP_MS = 200;
const SCRUB_GESTURE_GAP_MS = 180;
// Safari / macOS mouse wheels report vertical steps as multiples of this constant (same heuristic as MapLibre).
const MAC_WHEEL_STEP = 4.000244140625;
// Chromium discrete mouse wheel ticks emit wheelDeltaY multiples of 120 with ~50-120px deltaY across normal page zooms.
const MIN_DISCRETE_WHEEL_DELTA = 48;
const BASE_SCRUB_SECONDS_PER_PIXEL = 0.2;
const MIN_TRACK_WIDTH = 240;

export function normalizeWheelDelta(delta: number, deltaMode: number, pageSize = 400): number {
  if (deltaMode === 1) return delta * LINE_PIXELS;
  if (deltaMode === 2) return delta * pageSize;
  return delta;
}

export function scrubSecondsPerPixel(duration: number, speed: number, trackWidth: number): number {
  if (!(duration > 0) || !(speed > 0)) return 0;
  return Math.min(duration / Math.max(trackWidth, MIN_TRACK_WIDTH), BASE_SCRUB_SECONDS_PER_PIXEL * speed);
}

/**
 * Distinguish touchpad 2-finger pan from pinch-to-zoom and notched vertical mouse wheel zoom.
 * Pinch (`ctrlKey`/`metaKey`) and vertical mouse wheel zoom pass through to MapLibre's scrollZoom;
 * touchpad 2-finger scrolling and horizontal scrolling pan the map.
 */
export function createMapWheelClassifier() {
  let activePan = false;
  let lastTime = -Infinity;
  return {
    classify(e: WheelLike, now = performance.now(), pageSize = 400): MapWheelGesture {
      if (e.ctrlKey || e.metaKey) {
        activePan = false;
        lastTime = now;
        return {action: 'zoom'};
      }
      if (e.deltaX === 0 && e.deltaY === 0) return {action: 'ignore'};
      if (now - lastTime > PAN_GESTURE_GAP_MS) activePan = false;
      lastTime = now;

      if (e.deltaMode !== 0) {
        if (e.deltaX === 0 && !e.shiftKey) {
          activePan = false;
          return {action: 'zoom'};
        }
        const rawX = e.deltaX !== 0 ? e.deltaX : e.deltaY;
        const rawY = e.deltaX !== 0 ? e.deltaY : 0;
        return {
          action: 'pan',
          dx: normalizeWheelDelta(rawX, e.deltaMode, pageSize) * MAP_PAN_SCALE,
          dy: normalizeWheelDelta(rawY, e.deltaMode, pageSize) * MAP_PAN_SCALE,
        };
      }

      if (e.deltaX !== 0) {
        activePan = true;
        return {action: 'pan', dx: e.deltaX * MAP_PAN_SCALE, dy: e.deltaY * MAP_PAN_SCALE};
      }
      if (e.shiftKey) {
        activePan = true;
        return {action: 'pan', dx: e.deltaY * MAP_PAN_SCALE, dy: 0};
      }
      if (activePan) return {action: 'pan', dx: 0, dy: e.deltaY * MAP_PAN_SCALE};

      const isDiscreteWheel =
        typeof e.wheelDeltaY === 'number' &&
        e.wheelDeltaY !== 0 &&
        e.wheelDeltaY % 120 === 0 &&
        Math.abs(e.deltaY) >= MIN_DISCRETE_WHEEL_DELTA;
      const isMacMouseWheel = Math.abs(e.deltaY) % MAC_WHEEL_STEP === 0;
      if (isDiscreteWheel || isMacMouseWheel) return {action: 'zoom'};

      activePan = true;
      return {action: 'pan', dx: 0, dy: e.deltaY * MAP_PAN_SCALE};
    },
    reset() {
      activePan = false;
      lastTime = -Infinity;
    },
  };
}

/**
 * Convert horizontal wheel / 2-finger touchpad gestures into replay timeline deltas.
 * When `allowVerticalScroll` is true (e.g. over the replay transcript), gestures lock to vertical
 * scrolling unless they clearly start horizontally, preventing diagonal drift from scrubbing.
 */
export function createTimelineWheelScrubber(allowVerticalScroll: boolean) {
  let axis: 'scrub' | 'scroll' | null = null;
  let lastTime = -Infinity;
  return {
    handle(
      e: WheelLike,
      duration: number,
      speed: number,
      trackWidth: number,
      now = performance.now(),
    ): TimelineScrubGesture {
      if (e.ctrlKey || e.metaKey) {
        axis = null;
        return {handled: false, deltaSeconds: 0};
      }
      const pageSize = Math.max(trackWidth, MIN_TRACK_WIDTH);
      const shiftHorizontal = !!e.shiftKey && e.deltaX === 0 && e.deltaY !== 0;
      const dx = normalizeWheelDelta(shiftHorizontal ? e.deltaY : e.deltaX, e.deltaMode, pageSize);
      const dy = shiftHorizontal ? 0 : normalizeWheelDelta(e.deltaY, e.deltaMode, pageSize);
      if (dx === 0 && dy === 0) return {handled: false, deltaSeconds: 0};

      if (now - lastTime > SCRUB_GESTURE_GAP_MS) axis = null;
      lastTime = now;

      if (axis === null) {
        if (shiftHorizontal) axis = 'scrub';
        else if (allowVerticalScroll) axis = Math.abs(dx) > Math.abs(dy) * 1.5 ? 'scrub' : 'scroll';
        else axis = Math.abs(dx) >= Math.abs(dy) && dx !== 0 ? 'scrub' : null;
      }

      if (axis !== 'scrub') return {handled: false, deltaSeconds: 0};
      const deltaSeconds = -dx * scrubSecondsPerPixel(duration, speed, trackWidth);
      return {handled: true, deltaSeconds: Object.is(deltaSeconds, -0) ? 0 : deltaSeconds};
    },
    reset() {
      axis = null;
      lastTime = -Infinity;
    },
  };
}
