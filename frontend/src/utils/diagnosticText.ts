// Best-effort display/export filter for diagnostics. It does not replace
// avoiding collection of sensitive data at the source.
export function diagnosticText(input: string): string {
    return input
        .replace(/-----BEGIN [^\n]*PRIVATE KEY-----[\s\S]*?(?:-----END [^\n]*PRIVATE KEY-----|$)/gi, '[private key removed]')
        .replace(/(https?:\/\/)[^/\s@]+@/gi, '$1[masked]@')
        .replace(/(\b(?:bearer|basic)\s+)[a-z0-9._~+/=-]+/gi, '$1[masked]')
        .replace(/((?:^|[\s"'?&,;{])(?:authorization|cookie|set-cookie|(?:access[_-]?)?token|id[_-]?token|api[_-]?key|client[_-]?secret|password|client-key-data|private[_-]?key|secret|refresh[_-]?token)["']?\s*[:=]\s*)(?:"(?:\\.|[^"\\])*"|'[^']*'|[^\s,;&}]+)/gi, '$1[masked]')
        .replace(/(https?:\/\/[^\s?"'#]+)\?[^\s"']+/gi, '$1?[masked]');
}

export function failureStage(raw: string) {
    if (/x509|certificate|tls/i.test(raw)) return 'TLS verification';
    if (/no such host|lookup .* on |dns/i.test(raw)) return 'DNS lookup';
    if (/forbidden|accessdenied/i.test(raw)) return 'Authorization';
    if (/credential|executable|authenticat|unauthorized/i.test(raw)) return 'Authentication';
    if (/kubeconfig|initializ/i.test(raw)) return 'Kubeconfig';
    if (/connection refused|timeout|deadline exceeded|unreachable|timed out/i.test(raw)) return 'Network';
    return 'API request';
}
