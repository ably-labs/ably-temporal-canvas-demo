import { channelNameFor, isValidCanvasId, workflowIdForCanvas } from '../../shared/config';

/** The canvas comes from `?canvas=<id>`, so a link shares it. */
export function currentCanvasId(): string {
  const requested = new URLSearchParams(window.location.search).get('canvas');
  return isValidCanvasId(requested) ? requested : 'main';
}

export function channelNameForCanvas(canvasId: string): string {
  return channelNameFor(__CHANNEL_TEMPLATE__, workflowIdForCanvas(canvasId));
}
