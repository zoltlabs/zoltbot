// Whether task chats get their own sidebar rows. Off by default: the sidebar lists agents, and
// task chats are reached from the Tasks page, the inbox and their manager.
import { createRoot, createSignal } from "solid-js";
import { DEFAULT_PREFERENCES } from "../../../../shared/preferences";

const [shown, setShown] = createRoot(() => createSignal(DEFAULT_PREFERENCES.sidebarTasks));

let following = false;
function follow() {
  if (following) return;
  following = true;
  const preferences = window.openbot?.preferences;
  if (!preferences) return;
  preferences.onChange((value) => setShown(value.sidebarTasks));
  void preferences
    .get()
    .then((value) => setShown(value.sidebarTasks))
    .catch(() => undefined);
}

/** The saved setting. Reading it starts following the preference. */
export function sidebarTasks(): boolean {
  follow();
  return shown();
}

export function setSidebarTasks(on: boolean) {
  setShown(on);
  void window.openbot?.preferences?.set({ sidebarTasks: on }).catch(() => undefined);
}
