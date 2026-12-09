"use client";

export const QUEUE_EVENT_NAME = "reupai:queue-updated";

export function notifyQueueEnqueued({ added = 1, totalQueued = null, title = "", message = "" } = {}) {
  if (typeof window === "undefined") return;
  window.dispatchEvent(
    new CustomEvent(QUEUE_EVENT_NAME, {
      detail: {
        showToast: true,
        added: Number(added) || 1,
        totalQueued: totalQueued != null ? Number(totalQueued) : null,
        title: String(title || "").trim(),
        message: String(message || "").trim(),
        ts: Date.now(),
      },
    }),
  );
}

export function notifyQueueChanged() {
  if (typeof window === "undefined") return;
  window.dispatchEvent(
    new CustomEvent(QUEUE_EVENT_NAME, {
      detail: {
        showToast: false,
        ts: Date.now(),
      },
    }),
  );
}
