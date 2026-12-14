export const CAPCUT_EDITOR_EVENT = "reupai:open-capcut-editor";

export function openCapCutManualEditor(item) {
  if (typeof window === "undefined" || !item?.video_id) return;
  window.dispatchEvent(new CustomEvent(CAPCUT_EDITOR_EVENT, { detail: item }));
}
