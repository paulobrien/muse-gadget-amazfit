# Local debug build. No downloads or phone installation.
$ErrorActionPreference="Stop"
Set-Location $PSScriptRoot
$sdk=if ($env:ANDROID_HOME) {$env:ANDROID_HOME} else {"$env:LOCALAPPDATA\Android\Sdk"}
$java=if ($env:JAVA_HOME) {$env:JAVA_HOME} else {"$env:ProgramFiles\Android\Android Studio\jbr"}
$env:JAVA_HOME=$java
$tools=Join-Path $sdk 'build-tools\36.1.0'
$api=Join-Path $sdk 'platforms\android-36\android.jar'
$out=Join-Path $PSScriptRoot ('build\'+[guid]::NewGuid().ToString('N'))
$null=New-Item -Type Directory -Path "$out\classes" -Force
function Invoke-LabTool([string]$tool) {
    & $tool @args
    if ($LASTEXITCODE) { throw "Failed to run $tool" }
}
Invoke-LabTool "$java\bin\javac.exe" -encoding UTF-8 --release 11 -classpath $api -d "$out\classes" RouteTest.java TelecomProbe.java RouteWindow.java
Invoke-LabTool "$java\bin\jar.exe" cf "$out\classes.jar" -C "$out\classes" .
Invoke-LabTool "$tools\d8.bat" --lib $api --min-api 31 --output $out "$out\classes.jar"
Invoke-LabTool "$tools\aapt2.exe" link -I $api --manifest AndroidManifest.xml -o "$out\unsigned.apk"
Invoke-LabTool "$java\bin\jar.exe" uf "$out\unsigned.apk" -C $out classes.dex
Invoke-LabTool "$tools\zipalign.exe" 4 "$out\unsigned.apk" "$out\aligned.apk"
$store=Join-Path $PSScriptRoot 'build\local-debug.p12'
if (!(Test-Path $store)) {
    Invoke-LabTool "$java\bin\keytool.exe" -genkeypair -keystore $store -storepass android -alias lab -keyalg RSA -keysize 2048 -validity 3650 -dname "CN=Local Debug"
}
$apk=Join-Path $PSScriptRoot 'build\MuseAudioLab.apk'
Invoke-LabTool "$tools\apksigner.bat" sign --ks $store --ks-pass pass:android --out $apk "$out\aligned.apk"
Invoke-LabTool "$tools\apksigner.bat" verify --verbose $apk
Invoke-LabTool "$tools\aapt2.exe" dump permissions $apk
Get-FileHash $apk
