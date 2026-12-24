# Invoked from the embedded copy with $owner, $domains and $commit supplied
# by Kubikles. The read-only invocation never modifies the resolver. Re-plan
# inside the elevated process because policy can change during the UAC prompt.
$ErrorActionPreference = 'Stop'
$marker = "Kubikles ingress v1 owner=$owner"
$server = '127.0.0.1'

# These are the returned DnsClient CIM property names. The switches accepted
# by Add-DnsClientNrptRule use different names.
function Test-AdditionalPolicy($rule) {
    return ($rule.DirectAccessEnabled -or $rule.DirectAccessQueryIPsecRequired -or
        $rule.DnsSecEnabled -or $rule.DnsSecValidationRequired -or $rule.DnsSecQueryIPsecRequired)
}

function Get-OwnedDomain($rule) {
    if ($rule.Comment -cne $marker) { return }
    $domain = ([string]$rule.DisplayName) -creplace '^Kubikles: ', ''
    $id = [guid]::Empty
    if ($rule.DisplayName -cne "Kubikles: $domain" -or
        $domain -cnotmatch '^[a-z0-9-]+(\.[a-z0-9-]+)+$' -or
        ![guid]::TryParse($rule.Name, [ref]$id) -or
        @($rule.Namespace).Count -ne 2 -or
        $rule.Namespace -cnotcontains $domain -or $rule.Namespace -cnotcontains ".$domain" -or
        @($rule.NameServers).Count -ne 1 -or @($rule.NameServers)[0] -ne $server -or
        (Test-AdditionalPolicy $rule)) {
        throw 'A Kubikles DNS rule was modified externally. Review the rule before retrying.'
    }
    return $domain
}

function Assert-FreeNamespace([string]$scope) {
    $suffix = $scope.TrimEnd('.').TrimStart('.').ToLowerInvariant()
    foreach ($domain in $domains) {
        if (!$suffix -or $suffix -eq $domain -or $suffix.EndsWith(".$domain") -or
            ($scope.StartsWith('.') -and $domain.EndsWith(".$suffix"))) {
            throw "Windows DNS policy '$scope' already covers part of '$domain'. Check VPN or Group Policy, or choose a different suffix."
        }
    }
}

function Test-EffectivePolicy {
    $found = @{}
    foreach ($policy in Get-DnsClientNrptPolicy -Effective) {
        foreach ($scope in $policy.Namespace) {
            if ($owned.ContainsKey($scope.TrimStart('.')) -and
                @($policy.NameServers).Count -eq 1 -and @($policy.NameServers)[0] -eq $server -and
                !(Test-AdditionalPolicy $policy)) {
                $found[$scope] = $true
            } else {
                Assert-FreeNamespace $scope
            }
        }
    }
    foreach ($domain in $domains) {
        if (!$found[$domain] -or !$found[".$domain"]) { return $false }
    }
    return $true
}

function Add-LocalRule($domain) {
    Add-DnsClientNrptRule -Namespace @($domain, ".$domain") -NameServers $server -DisplayName "Kubikles: $domain" -Comment $marker -PassThru
}

function Remove-LocalRule($rule, $domain) {
    # Delete by the exact returned ID after rechecking identity, scope and target.
    $current = @(Get-DnsClientNrptRule -Name $rule.Name)
    if ($current.Count -ne 1 -or $current[0].Name -ne $rule.Name -or (Get-OwnedDomain $current[0]) -cne $domain) {
        throw 'Windows DNS rules changed during setup. Retry the operation.'
    }
    Remove-DnsClientNrptRule -Name $rule.Name -Force
}

$owned = @{}
$foreign = @()
$added = @{}
$removed = @()
$failure = 11
try {
    foreach ($rule in Get-DnsClientNrptRule) {
        $domain = Get-OwnedDomain $rule
        if (!$domain) {
            $foreign += $rule.Namespace
        } elseif ($owned.ContainsKey($domain)) {
            throw "Several Kubikles rules exist for '$domain'. Review Windows DNS policy."
        } else {
            $owned[$domain] = $rule
        }
    }
    $add = @($domains | Where-Object { !$owned.ContainsKey($_) })
    $remove = @($owned.Keys | Where-Object { $domains -notcontains $_ })
    # A VPN conflict or a broken effective policy must never block a pure stop.
    if ($add.Count -or (!$remove.Count -and $domains.Count)) {
        foreach ($scope in $foreign) { Assert-FreeNamespace $scope }
        $effective = Test-EffectivePolicy
        if (!$add.Count -and !$effective) {
            $failure = 12
            throw 'Group Policy or a VPN is overriding the local DNS rules.'
        }
    }
    if (!$add.Count -and !$remove.Count) { exit 0 }
    if (!$commit) { exit 10 }

    $failure = 13
    foreach ($domain in $add) {
        $rule = Add-LocalRule $domain
        $added[$domain] = $rule
        if ((Get-OwnedDomain $rule) -cne $domain) { throw 'Unexpected Windows DNS rule.' }
        $owned[$domain] = $rule
    }
    if ($add.Count) {
        $failure = 12
        for ($attempt = 0; $attempt -lt 20; $attempt++) {
            if (Test-EffectivePolicy) { break }
            Start-Sleep -Milliseconds 100
        }
        if ($attempt -eq 20) { throw 'Windows did not activate the local DNS rules.' }
    }
    $failure = 13
    foreach ($domain in $remove) {
        Remove-LocalRule $owned[$domain] $domain
        $removed += $domain
    }
    exit 0
} catch {
    # Some managed PCs restrict even reading local policy to administrators.
    if (!$commit -and ($_.Exception -is [UnauthorizedAccessException] -or $_.CategoryInfo.Category -eq 'PermissionDenied')) {
        exit 10
    }
    [Console]::Error.WriteLine($_.Exception.Message)
    foreach ($domain in $added.Keys) {
        try { Remove-LocalRule $added[$domain] $domain } catch { $failure = 14 }
    }
    foreach ($domain in $removed) {
        try { $null = Add-LocalRule $domain } catch { $failure = 14 }
    }
    exit $failure
}
