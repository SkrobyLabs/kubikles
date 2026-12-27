import Convert from 'ansi-to-html';

/**
 * ANSI to HTML converter instance with dark theme settings.
 */
export const converter = new Convert({
    fg: '#FFF',
    bg: '#1e1e1e',
    newline: true,
    escapeXML: true
});

/**
 * Fix non-standard 4-digit 256-color codes (e.g., 0008 -> 8) to standard format.
 * Some log sources emit non-standard ANSI codes that need normalization.
 */
export const normalizeAnsiCodes = (text: any) => {
    return text.replace(/\x1b\[38;5;0*(\d{1,3})m/g, '\x1b[38;5;$1m')
               .replace(/\x1b\[48;5;0*(\d{1,3})m/g, '\x1b[48;5;$1m');
};

/**
 * Strip all ANSI escape codes from text (for search matching).
 */
export const stripAnsiCodes = (text: any) => {
    // eslint-disable-next-line no-control-regex
    return text.replace(/\x1b\[[0-9;]*m/g, '');
};


/**
 * Convert input datetime string to RFC3339 format.
 */
export const toRFC3339 = (str: any) => {
    if (!str) return '';
    let normalized = str.replace(' ', 'T');
    if (!normalized.includes(':00Z') && !normalized.endsWith('Z')) {
        if (normalized.length === 16) { // 2024-11-26T14:30
            normalized += ':00Z';
        } else if (normalized.length === 19) { // 2024-11-26T14:30:00
            normalized += 'Z';
        }
    }
    return normalized;
};

/** Only merged streams have a Kubikles [pod/container], [pod] or [container] prefix. */
export function parseLogPrefix(content: string) {
    const match = /^\[([a-z0-9][a-z0-9.-]*)(?:\/([a-z0-9][a-z0-9.-]*))?\](?: |$)/.exec(content);
    if (!match) return null;
    const rest = content.slice(match[0].length);
    return match[2]
        ? { type: 'pod-container' as const, podName: match[1], containerName: match[2], rest }
        : { type: 'single' as const, name: match[1], rest };
}

/**
 * Parse a raw log string (with timestamps) into structured log entries.
 * @param {string} rawLogs - Raw log string with newlines
 * @param {string} source - Source identifier for the log entries
 * @returns {Array<{timestamp: string, content: string, source: string}>}
 */
export const parseLogLines = (rawLogs: any, source: any) => {
    if (!rawLogs) return [];
    return rawLogs.split('\n')
        .filter((line: any) => line.trim())
        .map((line: any) => {
            // Remove only the transport separator. Indentation belongs to the payload.
            const match = line.match(/^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z)(?: |$)/);
            if (match) {
                return { timestamp: match[1], content: line.slice(match[0].length), source };
            }
            // Line without timestamp (shouldn't happen if we always fetch with timestamps)
            return { timestamp: '', content: line, source };
        });
};

export const appendUniqueLogEntries = (existing: any[], incoming: any[]): any[] => {
    const seen = new Set(existing.map((entry: any) => `${entry.timestamp}\u0000${entry.content}`));
    const unique = incoming.filter((entry: any) => {
        const key = `${entry.timestamp}\u0000${entry.content}`;
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
    });
    return unique.length ? [...existing, ...unique] : existing;
};

export const MAX_LOG_PAGES_PER_POLL = 5;

export async function drainLogPages(
    fetchPage: (cursor: string) => Promise<{ logs?: string; hasMore?: boolean }>,
    initialCursor: string,
    maxPages: number = MAX_LOG_PAGES_PER_POLL
): Promise<{ entries: any[]; cursor: string; truncated: boolean }> {
    let cursor = initialCursor;
    let entries: any[] = [];
    for (let page = 0; page < maxPages; page += 1) {
        const result = await fetchPage(cursor);
        const pageEntries = result.logs?.trim() ? parseLogLines(result.logs, 'poll') : [];
        if (pageEntries.length === 0) return { entries, cursor, truncated: false };
        entries = appendUniqueLogEntries(entries, pageEntries);
        const nextCursor = pageEntries.slice().reverse().find((entry: any) => entry.timestamp)?.timestamp;
        if (!nextCursor || nextCursor === cursor || !result.hasMore) {
            return { entries, cursor: nextCursor || cursor, truncated: false };
        }
        cursor = nextCursor;
    }
    return { entries, cursor, truncated: true };
}

/**
 * Highlight search matches in HTML while preserving ANSI color tags.
 * This handles cases where ANSI codes split text (e.g., ERR<code>]<code>text can match ERR]text).
 * @param {string} html - HTML string with ANSI-converted color spans
 * @param {string} plainText - Plain text without ANSI codes (for matching positions)
 * @param {RegExp} searchRegex - Search regex pattern
 * @returns {string} HTML with highlighted matches
 */
export const highlightMatchesInHtml = (html: any, plainText: any, searchRegex: any) => {
    if (!searchRegex) return html;

    // Find all matches in plain text (ANSI-stripped)
    searchRegex.lastIndex = 0;
    const matches = [];
    let match;
    while ((match = searchRegex.exec(plainText)) !== null) {
        matches.push({ start: match.index, end: match.index + match[0].length });
        if (match[0].length === 0) break;
    }

    if (matches.length === 0) return html;

    // Walk through HTML and plain text in parallel, inserting highlight marks
    // Key insight: HTML tags don't correspond to any plain text characters,
    // so we copy them while maintaining the highlight state (close before, reopen after)
    let result = '';
    let plainIdx = 0;
    let htmlIdx = 0;
    let matchIdx = 0;
    let inHighlight = false;

    while (htmlIdx < html.length && matchIdx <= matches.length) {
        // Check if we're at an HTML tag
        if (html[htmlIdx] === '<') {
            const tagEnd = html.indexOf('>', htmlIdx);
            if (tagEnd !== -1) {
                const tag = html.slice(htmlIdx, tagEnd + 1);
                // If we're in a highlight and this is a closing/opening span tag,
                // we need to close the mark, emit the tag, then reopen the mark
                if (inHighlight) {
                    result += '</mark>';
                    result += tag;
                    result += '<mark class="bg-yellow-500/50 text-inherit">';
                } else {
                    result += tag;
                }
                htmlIdx = tagEnd + 1;
                continue;
            }
        }

        // Check if we're at an HTML entity (e.g., &lt;, &gt;, &amp;)
        if (html[htmlIdx] === '&') {
            const entityEnd = html.indexOf(';', htmlIdx);
            if (entityEnd !== -1 && entityEnd - htmlIdx < 10) {
                // Check if we need to start highlight
                if (!inHighlight && matchIdx < matches.length && plainIdx === matches[matchIdx].start) {
                    result += '<mark class="bg-yellow-500/50 text-inherit">';
                    inHighlight = true;
                }

                // Copy the entity
                result += html.slice(htmlIdx, entityEnd + 1);
                htmlIdx = entityEnd + 1;
                plainIdx++; // Entity represents one character in plain text

                // Check if we need to end highlight
                if (inHighlight && matchIdx < matches.length && plainIdx === matches[matchIdx].end) {
                    result += '</mark>';
                    inHighlight = false;
                    matchIdx++;
                }
                continue;
            }
        }

        // Regular character
        // Check if we need to start highlight
        if (!inHighlight && matchIdx < matches.length && plainIdx === matches[matchIdx].start) {
            result += '<mark class="bg-yellow-500/50 text-inherit">';
            inHighlight = true;
        }

        result += html[htmlIdx];
        htmlIdx++;
        plainIdx++;

        // Check if we need to end highlight
        if (inHighlight && matchIdx < matches.length && plainIdx === matches[matchIdx].end) {
            result += '</mark>';
            inHighlight = false;
            matchIdx++;
        }
    }

    // Copy any remaining HTML
    if (htmlIdx < html.length) {
        result += html.slice(htmlIdx);
    }

    // Close any unclosed highlight
    if (inHighlight) {
        result += '</mark>';
    }

    return result;
};

/**
 * Convert structured logs to visible format (what user sees - respects showTimestamps setting).
 */
export const logsToVisibleString = (logs: any, showTimestamps: any) => {
    return logs.map((entry: any) => {
        if (showTimestamps && entry.timestamp) {
            return `${entry.timestamp} ${entry.content}`;
        }
        return entry.content;
    }).join('\n');
};

/**
 * Convert structured logs to debug format (includes source markers).
 */
export const logsToDebugString = (logs: any) => {
    return logs.map((entry: any) => {
        const sourceMarker = `[${entry.source.toUpperCase()}]`;
        if (entry.timestamp) {
            return `${entry.timestamp} ${sourceMarker} ${entry.content}`;
        }
        return `${sourceMarker} ${entry.content}`;
    }).join('\n');
};
