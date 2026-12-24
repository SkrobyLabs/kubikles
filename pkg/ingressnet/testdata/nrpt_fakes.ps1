# In-memory DnsClient cmdlets. Do not import or call the Windows module.
$ErrorActionPreference = 'Stop'
$rules = @{}
$policies = @()
$settings = @{ failRemove = 0; removes = 0; failAdd = ''; override = $false; tamper = $false }

function New-TestRule($domain) {
    $id = [guid]::NewGuid().ToString('B')
    $rules[$id] = [pscustomobject]@{
        Name = $id
        DisplayName = "Kubikles: $domain"
        Comment = 'Kubikles ingress v1 owner=S-1-5-21-1001'
        Namespace = @($domain, ".$domain")
        NameServers = @('127.0.0.1')
        DnsSecEnabled = $false
        DirectAccessEnabled = $false
        DnsSecValidationRequired = $false
        DnsSecQueryIPsecRequired = $false
        DirectAccessQueryIPsecRequired = $false
    }
    return $rules[$id]
}

function Get-DnsClientNrptRule($Name) {
    if ($settings.denied) { throw [UnauthorizedAccessException]::new('Policy access denied') }
    if (!$Name) { return $rules.Values }
    if (!$rules.ContainsKey($Name)) { throw 'Unknown ID' }
    if ($settings.tamper) { $rules[$Name].Comment = 'changed' }
    return $rules[$Name]
}

function Get-DnsClientNrptPolicy([switch]$Effective) {
    if (!$Effective) { throw 'Must request effective policy' }
    $policies
    if (!$settings.override) {
        foreach ($rule in $rules.Values) {
            foreach ($scope in $rule.Namespace) {
                [pscustomobject]@{ Namespace = $scope; NameServers = $rule.NameServers[0] }
            }
        }
    }
}

function Add-DnsClientNrptRule($Namespace, $NameServers, $DisplayName, $Comment, [switch]$PassThru) {
    $domain = $Namespace[0]
    if ($settings.failAdd -eq $domain) { throw 'Add failed' }
    $rule = New-TestRule $domain
    if (!$PassThru -or $rule.Comment -cne $Comment -or $rule.DisplayName -cne $DisplayName -or
        ($Namespace -join ',') -cne "$domain,.$domain" -or $NameServers -ne '127.0.0.1') { throw 'Bad rule' }
    [Console]::WriteLine("ADD $domain")
    return $rule
}

function Remove-DnsClientNrptRule($Name, [switch]$Force) {
    $settings.removes++
    if ($settings.removes -eq $settings.failRemove) { throw 'Remove failed' }
    if (!$Force -or !$rules.ContainsKey($Name)) { throw 'Bad remove' }
    [Console]::WriteLine("REMOVE " + $rules[$Name].Namespace[0])
    $rules.Remove($Name)
}
function Start-Sleep($Milliseconds) {}
