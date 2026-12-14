// Remote-client stand-in for @tauri-apps/api/webview: the shared composer only
// uses it for native file drag-drop and zoom, neither of which exists here.
type DragDropEvent =
  | { type: 'enter' | 'over' | 'drop'; paths: string[]; position: { x: number; y: number } }
  | { type: 'leave' };

const webview = {
  onDragDropEvent: async (_handler: (event: { payload: DragDropEvent }) => void): Promise<() => void> => () => {},
  setZoom: async (_scale: number): Promise<void> => {},
};

export function getCurrentWebview() {
  return webview;
}
