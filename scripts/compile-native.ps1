$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
$cscCandidates = @(
    "C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe",
    "C:\Windows\Microsoft.NET\Framework\v4.0.30319\csc.exe"
)
$csc = $cscCandidates | Where-Object { Test-Path $_ } | Select-Object -First 1
if (-not $csc) {
    throw "Microsoft .NET Framework v4.0 csc.exe not found."
}

$src = Join-Path $root "lib\native_screen.cs"
$out = Join-Path $root "lib\native_screen.exe"
# /platform:anycpu compiles pure MSIL so Windows runs it natively as x64 on Intel/AMD and natively as ARM64 on Windows on ARM!
& $csc /nologo /optimize+ /platform:anycpu /target:exe /reference:Accessibility.dll "/out:$out" "$src"
if ($LASTEXITCODE -ne 0) {
    throw "Failed to compile native_screen.cs"
}
Write-Host "Compiled AnyCPU native_screen.exe -> $out"
