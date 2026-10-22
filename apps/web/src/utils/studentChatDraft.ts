import type { DraftContext } from "../services/teacherChat";

type DraftSource = {
  userId: string;
  classroomId: string;
  challengeId: string;
  key: string;
  read: () => DraftContext;
};
let current: DraftSource | null = null;
const listeners = new Set<() => void>();
// Only a getter is registered. Form values are read on an explicitly opted-in send.
export const draftStore = {
  subscribe(listener: () => void) {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  },
  getSnapshot() {
    return current;
  },
  register(source: Omit<DraftSource, "key">) {
    const registered = { ...source, key: crypto.randomUUID() };
    current = registered;
    listeners.forEach((listener) => listener());
    return () => {
      if (current !== registered) return;
      current = null;
      listeners.forEach((listener) => listener());
    };
  },
};
