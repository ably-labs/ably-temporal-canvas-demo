import { channelNameFor, resolveCanvasId, workflowIdForCanvas } from '../../shared/config';

/**
 * The canvas comes from `?canvas=<name>`, so a link shares it. Without one, it is the
 * CANVAS_NAME environment variable the app was built with, or "main".
 */
export function currentCanvasId(): string {
  return resolveCanvasId(new URLSearchParams(window.location.search).get('canvas'), __DEFAULT_CANVAS__);
}

/** The channel name is derived from the canvas: canvas -> workflow id -> CHANNEL_NAMESPACE template. */
export function channelNameForCanvas(canvasId: string): string {
  return channelNameFor(__CHANNEL_TEMPLATE__, workflowIdForCanvas(canvasId));
}
