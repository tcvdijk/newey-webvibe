import circle from '../../assets/circle.svg';
import expand from '../../assets/expand.svg';
import expandRot from '../../assets/expand_rot.svg';
import label from '../../assets/label.svg';
import line from '../../assets/line.svg';
import lock from '../../assets/lock.svg';
import lockRed from '../../assets/lock_red.svg';
import move from '../../assets/move_icon.svg';
import unlock from '../../assets/unlock.svg';

function image(src: string): HTMLImageElement {
  const img = new Image();
  img.src = src;
  return img;
}

/** Icons drawn on the canvas (group buttons, locked-edge marker). */
export const icons = {
  circle: image(circle),
  expand: image(expand),
  expandRot: image(expandRot),
  label: image(label),
  line: image(line),
  lock: image(lock),
  lockRed: image(lockRed),
  move: image(move),
  unlock: image(unlock),
};

/** Ask for a redraw once all icons have loaded. */
export function whenIconsLoaded(cb: () => void): void {
  for (const img of Object.values(icons)) img.addEventListener('load', cb, { once: true });
}
