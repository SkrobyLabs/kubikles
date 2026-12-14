export const COMMON_TIME_ZONES = [
    'UTC', 'Europe/London', 'Europe/Dublin', 'Europe/Paris', 'Europe/Berlin',
    'Europe/Helsinki', 'America/New_York', 'America/Chicago', 'America/Denver',
    'America/Los_Angeles', 'America/Phoenix', 'America/Toronto', 'America/Sao_Paulo',
    'Asia/Dubai', 'Asia/Kolkata', 'Asia/Singapore', 'Asia/Hong_Kong', 'Asia/Shanghai',
    'Asia/Tokyo', 'Asia/Seoul', 'Australia/Sydney', 'Australia/Perth', 'Pacific/Auckland',
];

export function isValidClockTimeZone(timeZone: string): boolean {
    try {
        new Intl.DateTimeFormat('en-GB', { timeZone });
        return true;
    } catch {
        return false;
    }
}

export function getClockTimeZones(systemZone = Intl.DateTimeFormat().resolvedOptions().timeZone): string[] {
    // Some engines report "Etc/Unknown" when they cannot detect the zone. Skip a zone that Intl rejects.
    const system = systemZone && isValidClockTimeZone(systemZone) ? [systemZone] : [];
    return [...new Set(['UTC', ...system, ...COMMON_TIME_ZONES])];
}

export function filterClockTimeZones(zones: string[], query: string): string[] {
    const normalize = (value: string) => value.replace(/_/g, ' ').toLowerCase();
    return zones.filter(zone => normalize(zone).includes(normalize(query.trim())));
}

export function createClockFormatter(timeZone: string): Intl.DateTimeFormat {
    return new Intl.DateTimeFormat('en-GB', {
        timeZone: isValidClockTimeZone(timeZone) ? timeZone : 'UTC', year: 'numeric', month: 'short', day: '2-digit',
        hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
    });
}
