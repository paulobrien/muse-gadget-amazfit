#requires -Version 7.2
param([switch]$Personal,[switch]$BipMax)
if ($Personal -and $BipMax) {throw 'No personal builds for Bip Max'}
$expectedId=1074936
$label='Muse'
$suffix = if ($BipMax) {'-bip'} elseif ($Personal) {'-personal'} else {''}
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
    if ($manifest.app.appName -cne $label -or $manifest.i18n.'en-US'.appName -cne $label -or
        $manifest.app.icon -cne 'icon.png' -or $manifest.app.appId -ne $expectedId) {
        throw 'Unexpected Muse launcher name, icon or app ID.'
    }
}

function Confirm-ZeppTargets($manifest) {
    $ids = ($manifest.platforms.deviceSource | Sort-Object) -join ','
    if ($ids -ne $devices) { throw "Unexpected device targets $ids" }
}

$outer = [IO.Compression.ZipFile]::OpenRead($bundle.FullName)
try {
    $manifest = Read-ZeppManifest $outer 'manifest.json'
    if ($manifest.zpks.Count -ne 2) { throw 'Expected both watch packages.' }
    $models=$manifest.zpks | ForEach-Object {($_.platforms.deviceSource | Sort-Object) -join ','}
    if (($models | Sort-Object) -join ';' -ne '10944768,10944769,10944771,10948867;11206915') { throw 'Wrong model set' }
    $seen=@{}
    foreach ($target in $manifest.zpks) {
    $rect=$target.platforms.deviceSource -contains 11206915
    $width=if ($rect) {432} else {466}
    $devices=if ($rect) {'11206915'} else {'10944768,10944769,10944771,10948867'}
    $pages=if ($rect) {'page/setup,page/index'} else {'page/index,page/setup'}
    $entry=if ($rect) {'bip'} else {'index'}
    $model=if ($rect) {'bip'} else {'active'}
    Confirm-ZeppTargets $target
    $bytes = Get-ZeppBytes $outer $target.name
    if ([Convert]::ToHexString([Security.Cryptography.MD5]::HashData($bytes)) -ne $target.md5) {
        throw 'Package checksum differs from the Zeus manifest.'
    }


$package = [IO.Compression.ZipArchive]::new([IO.MemoryStream]::new($bytes), 'Read')
try {
    $watch = [IO.Compression.ZipArchive]::new($package.GetEntry('device.zip').Open(), 'Read')
    try {
        $config = Read-ZeppManifest $watch 'app.json'
        Confirm-ZeppTargets $config
        Confirm-MuseLabel $config
        if ($config.app.appId -ne $expectedId -or
            $config.app.version.name -ne $source.app.version.name -or
            $config.app.version.code -ne $source.app.version.code -or
            $config.designWidth -ne $width -or ($config.permissions -join ',') -cne 'device:os.mic,data:os.device.info,device:os.alarm' -or
            ($config.module.'app-service'.services -join ',') -ne 'app-service/hourly' -or
            $config.module.'app-side'.path -ne "app-side/$entry" -or $config.module.setting.path -ne "setting/$entry" -or
            ($config.module.page.pages -join ',') -ne $pages) {
            throw 'Unexpected watch configuration.'
        }
        if (!$watch.GetEntry('page/setup.bin').Length) {throw 'Missing setup page'}
        foreach ($file in 'app.bin','app-service/hourly.bin','page/index.bin','assets/icon.png','assets/signal.png') {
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
            $phone.module.'app-side'.path -ne "app-side/$entry" -or $phone.module.setting.path -ne "setting/$entry" -or
            !$side.GetEntry('app-side.js').Length) { throw 'Missing or mismatched companion.' }
        $js=[Text.Encoding]::UTF8.GetString((Get-ZeppBytes $side 'app-side.js'))
        $ui=[Text.Encoding]::UTF8.GetString((Get-ZeppBytes $side 'setting.js'))
        if (!$ui.Contains('AppSettingsPage') -or !$ui.Contains('Test connection') -or
            !$ui.Contains('Relay URL') -or !$js.Contains('/health') -or !$js.Contains('muse-origin-v1')) {throw 'Missing relay settings'}
        if (($js+$ui) -match 'https://[a-z0-9-]+\.[a-z0-9-]+\.workers\.dev' -and
            (($js+$ui).Replace('https://worker.account.workers.dev','') -match 'https://[a-z0-9-]+\.[a-z0-9-]+\.workers\.dev')) { throw 'Unexpected baked-in Worker' }
        if (!$js.Contains('("'+$model+'")')) {throw 'Wrong companion storage profile'}
        if ($side.Entries.FullName -match '\.(opus|wav|mp3)$') { throw 'Unexpected audio in phone bundle.' }
        "Phone service and watch app verified at version $($phone.app.version.name)."
    } finally { $side.Dispose() }
} finally { $package.Dispose() }

$seen[$model]=$bytes
    }
} finally { $outer.Dispose() }
$bytes=if($BipMax){,$seen['bip']}else{,$seen['active']}
$path = Join-Path $bundle.DirectoryName "Muse-$($source.app.version.name)$suffix.zpk"
[IO.File]::WriteAllBytes($path, $bytes)
"Verified $($bundle.Name) for $label on all four Active 3 Premium IDs and Bip Max."
Get-FileHash -LiteralPath $path -Algorithm SHA256 | Format-List Path,Hash
