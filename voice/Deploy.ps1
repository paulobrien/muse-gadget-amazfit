param([Parameter(Mandatory)][string]$Email,[switch]$IdleUpdate)
$ErrorActionPreference='Stop'
Set-Location $PSScriptRoot
$wrangler='./node_modules/.bin/wrangler.cmd'
$info=& $wrangler whoami 2>&1|Out-String
$ids=[regex]::Matches($info,'\b[0-9a-f]{32}\b')
if($LASTEXITCODE -or $ids.Count -ne 1 -or $info -notmatch ('(?im)\bassociated with the email[ \t]+'+[regex]::Escape($Email)+'\.?[ \t]*\r?$')){throw 'Wrong Cloudflare login'}
$env:CLOUDFLARE_ACCOUNT_ID=$ids[0].Value
$dir="$HOME/AppData/Local/MuseGadget/WatchVoice"
if(!(Test-Path $dir)) {
    New-Item -ItemType Directory -Path $dir|Out-Null
    & icacls.exe $dir /inheritance:r /grant:r "$([Security.Principal.WindowsIdentity]::GetCurrent().Name):(OI)(CI)F" | Out-Null
    if ($LASTEXITCODE) {throw 'Cannot secure key directory'}
}
$keys="$dir/worker.json"
if(!(Test-Path $keys)){
    if(Test-Path "$dir/host.txt"){throw 'Restore the original keys first'}
    $secret=@{}
    foreach ($k in 'ADMIN','VAULT'){$secret[$k]=[Convert]::ToHexString([Security.Cryptography.RandomNumberGenerator]::GetBytes(32)).ToLowerInvariant()}
    $secret|ConvertTo-Json|Set-Content -Encoding utf8NoBOM -Path $keys
}
$flags = @()
if ($IdleUpdate) { $flags = @('--durable-objects-code-update-mode','immediate','--containers-rollout','immediate') }
$deploy=& $wrangler deploy --secrets-file $keys @flags 2>&1|Out-String
if ($LASTEXITCODE -or $deploy -notmatch 'https://muse-watch-voice\.[a-z0-9-]+\.workers\.dev'){
  $deploy -split '\r?\n'|Where-Object {$_ -match 'ERROR|failed|invalid|not found|not supported' -and $_ -notmatch 'token|secret|bearer|[0-9a-f]{32}'}|Select-Object -Last 10
  throw 'Voice deployment failed'
}
$base=$Matches[0]
Set-Content "$dir/host.txt" -Value $base -Encoding ascii
Set-Content ../app-side/endpoint.js -Value "export const endpoint = '$base'" -Encoding ascii
Write-Output 'Deployed watch voice on verified Cloudflare account.'
