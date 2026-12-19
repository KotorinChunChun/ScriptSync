export type Range = {
    start: number;
    end: number;
    cutStart?: number;
    cutEnd?: number;
};

export const eps = .0001;

export const fingerprint = (range: Range) => [range.start, range.end, range.cutStart ?? "", range.cutEnd ?? ""].map(value => typeof value === "number" ? value.toFixed(4) : value).join(":");

export const same = (a: Range, b: Range) => fingerprint(a) === fingerprint(b);

export const edited = (range: Range, duration: number) => range.start > eps || range.end < duration - eps || range.cutStart !== undefined;

export function valid(range: Range, duration: number) {
    if (!Number.isFinite(range.start) || !Number.isFinite(range.end) || range.start < 0 || range.end <= range.start || range.end > duration)
        return false;
    if ((range.cutStart === undefined) !== (range.cutEnd === undefined))
        return false;
    return range.cutStart === undefined || range.cutEnd === undefined || Number.isFinite(range.cutStart) && Number.isFinite(range.cutEnd) && range.cutStart > range.start && range.cutEnd < range.end && range.cutEnd > range.cutStart;
}

// 途中削除の境界に到達した瞬間から、削除区間の後ろを指す。
export function originalPosition(range: Range, position: number) {
    if (range.cutStart !== undefined && range.cutEnd !== undefined && position >= range.cutStart - range.start) {
        return Math.min(range.end, position + range.start + range.cutEnd - range.cutStart);
    }
    return Math.min(range.end, position + range.start);
}
