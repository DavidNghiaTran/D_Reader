param(
    [string]$AppVersion = "1.0.0",
    [switch]$SkipTests
)

$ErrorActionPreference = "Stop"
$ProjectRoot = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $ProjectRoot

Write-Host "========================================" -ForegroundColor Cyan
Write-Host "  D_Reader Windows EXE Builder v$AppVersion" -ForegroundColor Cyan
Write-Host "========================================" -ForegroundColor Cyan

# 1. Tim JDK co jlink.exe va jpackage.exe
function Find-JdkBin {
    $candidates = @()
    if ($env:JAVA_HOME) {
        $candidates += (Join-Path $env:JAVA_HOME "bin")
    }
    $candidates += "D:\Program Files\Java\jdk-25.0.2\bin"
    $jpkgCmd = Get-Command jpackage.exe -ErrorAction SilentlyContinue
    if ($jpkgCmd) {
        $candidates += (Split-Path -Parent $jpkgCmd.Source)
    }
    foreach ($bin in $candidates) {
        if ($bin -and (Test-Path (Join-Path $bin "jpackage.exe")) -and (Test-Path (Join-Path $bin "jlink.exe"))) {
            return $bin
        }
    }
    return $null
}

$JdkBin = Find-JdkBin
if (-not $JdkBin) {
    throw "Khong tim thay JDK co jlink.exe va jpackage.exe. Vui long cai JDK 17+ va dat JAVA_HOME."
}

$Jlink = Join-Path $JdkBin "jlink.exe"
$Jpackage = Join-Path $JdkBin "jpackage.exe"
Write-Host "[1/6] Su dung JDK: $JdkBin" -ForegroundColor Green

# 2. Dong goi Spring Boot JAR
Write-Host "[2/6] Dang build file JAR bang Maven..." -ForegroundColor Yellow
$mvnArgs = @("clean", "package")
if ($SkipTests) {
    $mvnArgs += "-DskipTests"
}
& "$ProjectRoot\mvnw.cmd" @mvnArgs
if ($LASTEXITCODE -ne 0) {
    throw "Maven build that bai (exit code $LASTEXITCODE)."
}

$MainJarName = "dreader-0.0.1-SNAPSHOT.jar"
$MainJarPath = Join-Path $ProjectRoot "target\$MainJarName"
if (-not (Test-Path $MainJarPath)) {
    throw "Khong tim thay $MainJarPath sau khi build."
}

# 3. Chuan bi thu muc input sach chi chua file JAR chinh
Write-Host "[3/6] Dang chuan bi thu muc jpackage-input..." -ForegroundColor Yellow
$InputDir = Join-Path $ProjectRoot "target\jpackage-input"
if (Test-Path $InputDir) { Remove-Item $InputDir -Recurse -Force }
New-Item -ItemType Directory -Path $InputDir | Out-Null
Copy-Item $MainJarPath -Destination (Join-Path $InputDir $MainJarName)

# 4. Tao custom JRE toi uu bang jlink
Write-Host "[4/6] Dang tao Java Runtime toi uu (custom-jre)..." -ForegroundColor Yellow
$RuntimeDir = Join-Path $ProjectRoot "target\custom-jre"
if (Test-Path $RuntimeDir) { Remove-Item $RuntimeDir -Recurse -Force }

$Modules = "java.base,java.compiler,java.desktop,java.instrument,java.logging,java.management,java.naming,java.net.http,java.prefs,java.rmi,java.scripting,java.security.jgss,java.security.sasl,java.sql,java.transaction.xa,java.xml,java.xml.crypto,jdk.crypto.ec,jdk.crypto.mscapi,jdk.httpserver,jdk.unsupported,jdk.zipfs"

& $Jlink `
    --add-modules $Modules `
    --strip-debug `
    --no-man-pages `
    --no-header-files `
    --compress=zip-6 `
    --output $RuntimeDir
if ($LASTEXITCODE -ne 0) {
    throw "jlink that bai (exit code $LASTEXITCODE)."
}

# 5. Dong goi thu muc Portable: dist\D_Reader\D_Reader.exe
Write-Host "[5/6] Dang tao dist\D_Reader\D_Reader.exe bang jpackage..." -ForegroundColor Yellow
$DistDir = Join-Path $ProjectRoot "dist"
$AppImageDir = Join-Path $DistDir "D_Reader"
$PortableZip = Join-Path $DistDir "D_Reader-Windows-Portable.zip"
$InstallerExe = Join-Path $DistDir "D_Reader-$AppVersion.exe"

if (Test-Path $AppImageDir) { Remove-Item $AppImageDir -Recurse -Force }
if (Test-Path $PortableZip) { Remove-Item $PortableZip -Force }
if (Test-Path $InstallerExe) { Remove-Item $InstallerExe -Force }
New-Item -ItemType Directory -Path $DistDir -Force | Out-Null

& $Jpackage `
    --type app-image `
    --name "D_Reader" `
    --app-version $AppVersion `
    --vendor "D_Reader" `
    --description "D_Reader - Trinh doc sach & nghe TTS Tieng Viet" `
    --input $InputDir `
    --main-jar $MainJarName `
    --runtime-image $RuntimeDir `
    --dest $DistDir `
    --java-options "-Xms128m" `
    --java-options "-Xmx512m" `
    --java-options "-Dspring.profiles.active=standalone" `
    --java-options "-Ddreader.desktop=true" `
    --java-options "-Dfile.encoding=UTF-8"
if ($LASTEXITCODE -ne 0) {
    throw "jpackage app-image that bai (exit code $LASTEXITCODE)."
}

Write-Host "      Dang nen dist\D_Reader-Windows-Portable.zip..." -ForegroundColor Yellow
Compress-Archive -Path $AppImageDir -DestinationPath $PortableZip -Force

# 6. Neu co WiX Toolset thi tao them bo cai 1 file D_Reader-<version>.exe
$HasWix = (Get-Command wix.exe -ErrorAction SilentlyContinue) -or (Get-Command candle.exe -ErrorAction SilentlyContinue)
if ($HasWix) {
    Write-Host "[6/6] Phat hien WiX Toolset -> Dang tao bo cai 1 file D_Reader-$AppVersion.exe..." -ForegroundColor Yellow
    & $Jpackage `
        --type exe `
        --name "D_Reader" `
        --app-version $AppVersion `
        --vendor "D_Reader" `
        --description "D_Reader - Trinh doc sach & nghe TTS Tieng Viet" `
        --app-image $AppImageDir `
        --dest $DistDir `
        --win-dir-chooser `
        --win-menu `
        --win-shortcut `
        --win-per-user-install
    if ($LASTEXITCODE -ne 0) {
        throw "jpackage exe installer that bai (exit code $LASTEXITCODE)."
    }
} else {
    Write-Host "[6/6] Khong tim thay WiX tren may -> Bo qua bo cai .exe don le (da tao ban Portable D_Reader.exe + .zip)." -ForegroundColor DarkYellow
}

Write-Host ""
Write-Host "================ HOAN TAT ================" -ForegroundColor Green
$exePath = Join-Path $AppImageDir "D_Reader.exe"
$exeSize = [Math]::Round((Get-Item $exePath).Length / 1MB, 2)
$zipSize = [Math]::Round((Get-Item $PortableZip).Length / 1MB, 2)
Write-Host "Portable EXE : $exePath ($exeSize MB launcher, kem runtime trong thu muc)"
Write-Host "Portable ZIP : $PortableZip ($zipSize MB)"
if (Test-Path $InstallerExe) {
    $instSize = [Math]::Round((Get-Item $InstallerExe).Length / 1MB, 2)
    Write-Host "Installer EXE: $InstallerExe ($instSize MB)"
}
Write-Host "==========================================" -ForegroundColor Green
