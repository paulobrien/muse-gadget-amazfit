#requires -Version 7.2
param([switch]$Personal)
$suffix = if ($Personal) {'-personal'} else {''}
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$source = Get-Content -Raw -LiteralPath (Join-Path $root 'app.json') | ConvertFrom-Json
$bundle = Get-Item -LiteralPath (Join-Path $root "dist/Muse$suffix.zab") -ErrorAction SilentlyContinue
if (!$bundle) { throw 'Run npm run build first.' }

function Read-ZeppManifest($archive, $name) {
    $reader = [IO.StreamReader]::new($archive.GetEntry($name).Open())
    try { $reader.ReadToEnd() | ConvertFrom-Json } finally { $reader.Dispose() }
}

function Get-ZeppBytes($archive, $name) {
    $stream = $archive.GetEntry($name).Open()
    $buffer = [IO.MemoryStream]::new()
    try { $stream.CopyTo($buffer); return ,$buffer.ToArray() }
    finally { $stream.Dispose(); $buffer.Dispose() }
}

function Confirm-MuseLabel($manifest) {
    if ($manifest.app.appName -cne 'Muse' -or $manifest.i18n.'en-US'.appName -cne 'Muse' -or
        $manifest.app.icon -cne 'icon.png' -or $manifest.app.appId -ne 1074936) {
        throw 'Unexpected Muse launcher name, icon or app ID.'
    }
}

function Confirm-ZeppTargets($manifest) {
    $ids = ($manifest.platforms.deviceSource | Sort-Object) -join ','
    if ($ids -ne '10944768,10944769,10944771,10948867') { throw "Unexpected device targets $ids" }
}

$outer = [IO.Compression.ZipFile]::OpenRead($bundle.FullName)
try {
    $manifest = Read-ZeppManifest $outer 'manifest.json'
    if ($manifest.zpks.Count -ne 1) { throw 'Expected a single watch package.' }
    $target = $manifest.zpks[0]
    Confirm-ZeppTargets $target
    $bytes = Get-ZeppBytes $outer $target.name
    if ([Convert]::ToHexString([Security.Cryptography.MD5]::HashData($bytes)) -ne $target.md5) {
        throw 'Package checksum differs from the Zeus manifest.'
    }
} finally { $outer.Dispose() }

$package = [IO.Compression.ZipArchive]::new([IO.MemoryStream]::new($bytes), 'Read')
try {
    $watch = [IO.Compression.ZipArchive]::new($package.GetEntry('device.zip').Open(), 'Read')
    try {
        $config = Read-ZeppManifest $watch 'app.json'
        Confirm-ZeppTargets $config
        Confirm-MuseLabel $config
        if ($config.app.appId -ne $source.app.appId -or
            $config.app.version.name -ne $source.app.version.name -or
            $config.app.version.code -ne $source.app.version.code -or
            $config.designWidth -ne 466 -or ($config.permissions -join ',') -cne 'device:os.mic,data:os.device.info' -or
            $config.module.'app-side'.path -ne 'app-side/index' -or
            ($config.module.page.pages -join ',') -ne 'page/index') {
            throw 'Unexpected watch configuration.'
        }
        foreach ($file in 'app.bin','page/index.bin','assets/icon.png','assets/signal.png') {
            if (!$watch.GetEntry($file).Length) { throw "Missing or empty $file" }
        }
        foreach ($i in 0..29) {
            if (!$watch.GetEntry("assets/muse/frame_$i.png").Length) { throw "Missing portrait frame $i" }
        }
        if (@($watch.Entries.FullName -match '^assets/muse/[lr].*\.png$').Count -ne 40) { throw 'Missing activity artwork' }
        if ($watch.Entries.FullName -match '\.(opus|wav|mp3)$') { throw 'Unexpected audio in package.' }
    } finally { $watch.Dispose() }
    $side = [IO.Compression.ZipArchive]::new($package.GetEntry('app-side.zip').Open(), 'Read')
    try {
        $phone = Read-ZeppManifest $side 'app.json'
        Confirm-MuseLabel $phone
        if ($phone.app.appId -ne $config.app.appId -or
            $phone.app.version.code -ne $config.app.version.code -or
            $phone.module.'app-side'.path -ne 'app-side/index' -or
            !$side.GetEntry('app-side.js').Length) { throw 'Missing or mismatched companion.' }
        if ($side.Entries.FullName -match '\.(opus|wav|mp3)$') { throw 'Unexpected audio in phone bundle.' }
        "Phone service and watch app verified at version $($phone.app.version.name)."
    } finally { $side.Dispose() }
} finally { $package.Dispose() }

$path = Join-Path $bundle.DirectoryName "Muse-$($source.app.version.name)$suffix.zpk"
[IO.File]::WriteAllBytes($path, $bytes)
"Verified $($bundle.Name) for all four Active 3 Premium variants."
Get-FileHash -LiteralPath $path -Algorithm SHA256 | Format-List Path,Hash
