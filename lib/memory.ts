import v8 from "v8";
import vm from "vm";

let gc: (() => void) | null | undefined;

/**
 * Runs a full garbage collection. A poll allocates a lot for a short time,
 * and without this V8 hands that memory back over many minutes, so the app
 * shows its busiest moment for most of the time. Returns whether it ran.
 */
export function collectGarbage(): boolean {
  if (gc === undefined) {
    try {
      v8.setFlagsFromString('--expose-gc');
      gc = vm.runInNewContext('gc') as () => void;
    } catch {
      gc = null;
    }
  }
  if (!gc) return false;
  try {
    gc();
    return true;
  } catch {
    return false;
  }
}
