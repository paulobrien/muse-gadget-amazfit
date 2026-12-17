param([string]$Sdk = "$PSScriptRoot/../../muse-gadget/sdk")
$ErrorActionPreference = 'Stop'
$rev='093f53098a6398d9d3f86f32864978ea59cb2f6c'
$dest=Join-Path $PSScriptRoot '.sdk'
New-Item -ItemType Directory -Force -Path $dest | Out-Null
git -C $Sdk archive -o "$dest/sdk.zip" $rev linux/src/musegadget LICENSE
if ($LASTEXITCODE) { throw "Fetch upstream revision $rev first" }
Expand-Archive -Force -LiteralPath "$dest/sdk.zip" -DestinationPath $dest
