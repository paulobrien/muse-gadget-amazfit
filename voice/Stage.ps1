param([string]$Sdk)
$ErrorActionPreference = 'Stop'
$rev='093f53098a6398d9d3f86f32864978ea59cb2f6c'
# No sibling checkout required. Cache only the pinned upstream commit.
if (!$Sdk) {
    $Sdk=Join-Path $PSScriptRoot '../.local/upstream-sdk.git'
    if (!(Test-Path -LiteralPath $Sdk)) {
        git init --quiet --bare $Sdk
        if ($LASTEXITCODE) { throw 'Could not initialise the local SDK cache' }
    }
    $found=git -C $Sdk rev-parse --verify --quiet "$rev^{commit}"
    if ($LASTEXITCODE -or $found -ne $rev) {
        git -C $Sdk fetch --quiet --no-tags --depth=1 https://github.com/facebookincubator/muse-gadget-sdk.git $rev
        if ($LASTEXITCODE) { throw "Cannot fetch upstream SDK $rev. Use -Sdk with a local checkout containing it." }
    }
}
$dest=Join-Path $PSScriptRoot '.sdk'
New-Item -ItemType Directory -Force -Path $dest | Out-Null
git -c core.autocrlf=false -C $Sdk archive -o "$dest/sdk.zip" $rev linux/src/musegadget LICENSE
if ($LASTEXITCODE) { throw "Fetch upstream revision $rev first" }
Expand-Archive -Force -LiteralPath "$dest/sdk.zip" -DestinationPath $dest
