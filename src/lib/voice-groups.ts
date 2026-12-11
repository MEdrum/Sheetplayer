export const builtInVoiceGroups = [
  { id: "soprano", label: "Soprano", abbreviation: "Sop.", defaultEnabled: true },
  { id: "mezzo", label: "Mezzo", abbreviation: "Mez.", defaultEnabled: true },
  { id: "alto", label: "Alto", abbreviation: "Alt.", defaultEnabled: true },
  { id: "contralto", label: "Contralto", abbreviation: "Contr.", defaultEnabled: false },
  { id: "countertenor", label: "Countertenor", abbreviation: "Cten.", defaultEnabled: false },
  { id: "tenor", label: "Tenor", abbreviation: "Ten.", defaultEnabled: true },
  { id: "baritone", label: "Baritone", abbreviation: "Bar.", defaultEnabled: false },
  { id: "bass", label: "Bass", abbreviation: "Bass", defaultEnabled: true }
] as const;

export type VoiceGroupId = (typeof builtInVoiceGroups)[number]["id"] | `custom-${string}`;
export type VoiceGroup = { id: VoiceGroupId; label: string; abbreviation: string };
export interface VoiceGroupConfig {
  enabled: VoiceGroupId[];
  custom: VoiceGroup[];
}

export const defaultVoiceGroupConfig: VoiceGroupConfig = {
  enabled: builtInVoiceGroups.filter(({ defaultEnabled }) => defaultEnabled).map(({ id }) => id),
  custom: []
};

export function isVoiceGroupId(value: unknown): value is VoiceGroupId {
  return typeof value === "string" &&
    (builtInVoiceGroups.some(({ id }) => id === value) || /^custom-[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value));
}

export function parseVoiceGroupConfig(value: unknown): VoiceGroupConfig {
  if (!value || typeof value !== "object" || Array.isArray(value)) return structuredClone(defaultVoiceGroupConfig);
  const record = value as Record<string, unknown>;
  const custom: VoiceGroup[] = [];
  if (Array.isArray(record.custom)) {
    for (const candidate of record.custom) {
      if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) continue;
      const group = candidate as Record<string, unknown>;
      const { id, label, abbreviation } = group;
      if (typeof id !== "string" || !/^custom-[a-z0-9]+(?:-[a-z0-9]+)*$/.test(id) ||
          typeof label !== "string" || !label.trim() || label.length > 40 ||
          typeof abbreviation !== "string" || !abbreviation.trim() || abbreviation.length > 12 ||
          custom.some((voice) => voice.id === id || voice.label.toLocaleLowerCase() === label.trim().toLocaleLowerCase())) continue;
      custom.push({ id: id as VoiceGroupId, label: label.trim(), abbreviation: abbreviation.trim() });
      if (custom.length === 16) break;
    }
  }
  const allowed = new Set<string>([
    ...builtInVoiceGroups.map(({ id }) => id),
    ...custom.map(({ id }) => id)
  ]);
  const enabled = Array.isArray(record.enabled)
    ? [...new Set(record.enabled.filter((id): id is VoiceGroupId => isVoiceGroupId(id) && allowed.has(id)))]
    : [...defaultVoiceGroupConfig.enabled];
  return { enabled, custom };
}

export function voiceGroupOptions(config: VoiceGroupConfig): VoiceGroup[] {
  const enabled = new Set(config.enabled);
  return [
    ...builtInVoiceGroups.filter(({ id }) => enabled.has(id)).map(({ id, label, abbreviation }) => ({ id, label, abbreviation })),
    ...config.custom.filter(({ id }) => enabled.has(id))
  ];
}
