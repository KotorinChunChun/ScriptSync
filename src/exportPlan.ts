export type ExportSegment = {
    id: string;
    text: string;
    source_text?: string;
    hierarchy?: number[];
    kind?: number;
};

export type GapKey = "normal" | "part" | "chapter" | "section" | "head" | "tail";

export type Settings = {
    unit: string;
    naming: string;
    format: string;
    subtitle_format: "vtt" | "none";
    normalize: boolean;
    boundaries: string[];
    global_gaps: Record<GapKey, number>;
    blocks: Record<string, {
        name?: string;
        gaps?: Partial<Record<GapKey, {
            mode: string;
            value?: number;
        }>>;
    }>;
};

export const defaults = (): Settings => ({
    unit: "all", naming: "jp", format: "flac", subtitle_format: "vtt", normalize: true, boundaries: [], global_gaps: { normal: .3, part: 1.2, chapter: .8, section: .5, head: .1, tail: .3 }, blocks: {}
});

export function loaded(value: unknown): Settings {
    const base = defaults();
    if (!value || typeof value !== "object" || Array.isArray(value))
        return base;
    const v = structuredClone(value) as Partial<Settings>;
    return {
        ...base, ...v, subtitle_format: v.subtitle_format === "none" ? "none" : "vtt", boundaries: Array.isArray(v.boundaries) ? v.boundaries.filter(x => typeof x === "string") : [], global_gaps: { ...base.global_gaps, ...(v.global_gaps ?? {}) }, blocks: typeof v.blocks === "object" && v.blocks ? v.blocks : {}
    };
}

export function starts(settings: Settings, project: {
    segments: ExportSegment[];
}) {
    const all = project.segments;
    if (!all.length)
        return [];
    if (settings.unit === "custom")
        return [0, ...settings.boundaries.map(id => all.findIndex(s => s.id === id)).filter(i => i > 0)].sort((a, b) => a - b);
    if (settings.unit === "utterance")
        return all.map((_, i) => i);
    if (settings.unit === "all")
        return [0];
    const kind: {
        [key: string]: number;
    } = { part: 1, chapter: 2, section: 3 }, wanted = kind[settings.unit];
    return [0, ...all.map((s, i) => i && ((!!s.kind && s.kind <= wanted) || Array.from({ length: wanted }, (_, level) => level).some(level => s.hierarchy?.[level] !== all[i - 1].hierarchy?.[level])) ? i : -1).filter(i => i > 0)];
}

export function blockAt(settings: Settings, project: {
    segments: ExportSegment[];
}, index: number) {
    const points = starts(settings, project);
    const start = points[index] ?? 0;
    return { start, end: points[index + 1] ?? project.segments.length };
}

export function cleanFilenameText(value: string) {
    const clean = Array.from(value.trim().replace(/[<>:"/\\|?*\p{Cc}]/gu, "")).slice(0, 20).join("").replace(/[ .]+$/u, "");
    return clean || "script";
}

export function name(settings: Settings, project: {
    segments: ExportSegment[];
}, block: number) {
    const { start } = blockAt(settings, project, block), s = project.segments[start];
    return cleanFilenameText(settings.blocks[s?.id]?.name?.trim() || s?.source_text?.trim() || s?.text?.trim() || "script");
}

export function prefix(settings: Settings, project: {
    segments: ExportSegment[];
}, block: number) {
    const ordinal = `${String(block + 1).padStart(4, "0")}_`, h = project.segments[blockAt(settings, project, block).start]?.hierarchy ?? [];
    if (settings.naming === "none")
        return ordinal;
    if (settings.naming === "number") {
        const levels = h.filter(Boolean).map(value => String(value).padStart(2, "0"));
        return levels.length ? ordinal + levels.join("_") + "_" : ordinal;
    }
    const labels = ["部", "章", "節", "項"], levels = h.map((value, index) => value ? index === 3 ? `${String(value).padStart(2, "0")}項` : `第${value}${labels[index]}` : "").filter(Boolean);
    return levels.length ? ordinal + levels.join("_") + "_" : ordinal;
}

export function summaryKey(settings: Settings, project: {
    segments: ExportSegment[];
}) {
    return JSON.stringify({
        settings, segments: project.segments.map(segment => {
            const detail = segment as ExportSegment & {
                skip?: boolean;
                selected?: string | null;
                takes?: {
                    id: string;
                    duration: number;
                    trim_start?: number;
                    trim_end?: number;
                }[];
            };
            return {
                id: segment.id, hierarchy: segment.hierarchy, kind: segment.kind, skip: detail.skip, selected: detail.selected, takes: detail.takes
            };
        })
    });
}
