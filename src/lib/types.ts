export type ScoreFormat = "musicxml" | "mxl" | "mscz" | "midi";

export interface Score {
  id: string;
  name: string;
  path: string;
  format: ScoreFormat;
  modifiedAt: string | null;
  size: number | null;
  ready: boolean;
  audioTracks?: Record<string, string>;
  audioOptions?: { name: string; url: string }[];
  groups?: { id: string; name: string }[];
  sourceId?: string;
  shareUrl?: string;
  shareFiles?: Record<string, { modified: string | null; created: string | null; size: number | null; etag?: string }>;
  driveFile?: { id: string };
  pdfSource?: { path: string; driveId?: string };
  pdfUrl?: string;
  localPath?: string;
  visibility?: "private";
}

export interface Concert {
  id: string;
  groupId: string;
  groupIds?: string[];
  name: string;
  date: string;
  time: string;
  scoreIds: string[];
}

export type VoiceId = "soprano" | "mezzo" | "alto" | "tenor" | "bass" | string;

export interface Voice {
  id: VoiceId;
  name: string;
  abbreviation?: string;
  order: number;
}

export type AudioSource = "virtual" | "recorded" | "muted";

export interface Settings {
  hiddenScores: string[];
  recordingUsage: Record<string, boolean>;
  voiceVolumes: Record<string, number>;
  emphasizedVoices: string[];
  mutedVoices: string[];
  tempo: number;
  globalAudioSource: Exclude<AudioSource, "muted">;
  voiceMixes: Record<string, AudioSource>;
}
