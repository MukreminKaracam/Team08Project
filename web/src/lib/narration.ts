export type NarrationMode = "standard" | "parent";

export type NarrationCheck =
  | { status: "checked"; transcript: string; wordErrorRate: number }
  | { status: "unavailable"; message: string };

export type Narration = {
  revision: string;
  mode: NarrationMode;
  durationSeconds: number;
  check: NarrationCheck;
  approvedAt: string | null;
};

export type NarrationCapabilities = { standard: boolean; parent: boolean; whisper: boolean };

export type NarrationStatus = { narration: Narration | null; capabilities: NarrationCapabilities };
