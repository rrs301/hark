import { contextBridge, ipcRenderer } from "electron";
const send = ["toggle", "stop", "submit-text", "approve", "passthrough", "drag", "typing", "open-settings", "hide-card", "spoken"] as const;
const invoke = ["settings:get", "settings:set", "settings:key", "settings:test", "settings:speak", "settings:forget", "settings:log", "permission"] as const;
contextBridge.exposeInMainWorld("hark", {
  send: (ch: string, v?: unknown) => { if ((send as readonly string[]).includes(ch)) ipcRenderer.send(ch, v); },
  invoke: (ch: string, v?: unknown) => (invoke as readonly string[]).includes(ch) ? ipcRenderer.invoke(ch, v) : Promise.reject(new Error("Not allowed")),
  on: (fn: (m: unknown) => void) => { ipcRenderer.on("ui", (_e, m) => fn(m)); },
});
