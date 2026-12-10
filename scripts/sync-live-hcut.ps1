$ErrorActionPreference = "Stop"
$OutputEncoding = [Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
$ProgressPreference = "SilentlyContinue"

$repoDir = "C:\Users\moonroad\Projects\逆向分析\截图\Hcut-repo"
$liveDir = "C:\Users\moonroad\Projects\逆向分析\截图\Hcut"
$liveAppDir = Join-Path $liveDir "resources\app"
$electronZip = "$env:LOCALAPPDATA\electron\Cache\electron-v40.9.3-win32-x64.zip"
$stampedRefExe = Join-Path $repoDir "tmp\pe_check\Hcut.exe"
$stageDir = Join-Path $repoDir "tmp\electron40_stage"

if (-not (Test-Path -LiteralPath $electronZip)) {
    throw "Missing cached Electron zip: $electronZip"
}
if (-not (Test-Path -LiteralPath $stampedRefExe)) {
    throw "Missing stamped reference exe: $stampedRefExe"
}

# 1. Gracefully stop ONLY live Hcut processes inside $liveDir (strictly by PID!)
$procs = Get-Process | Where-Object {
    $p = try { $_.Path } catch { "" }
    $p -and $p.StartsWith($liveDir, [System.StringComparison]::OrdinalIgnoreCase)
}
foreach ($pr in $procs) {
    try {
        & taskkill.exe /PID $pr.Id /T /F 2>$null | Out-Null
    } catch {}
}
Start-Sleep -Milliseconds 600

# 2. Extract clean Electron 40.9.3 runtime
if (Test-Path -LiteralPath $stageDir) { Remove-Item -Recurse -Force -LiteralPath $stageDir }
New-Item -ItemType Directory -Force -Path $stageDir | Out-Null
$sevenZip = "$env:LOCALAPPDATA\electron-builder\Cache\7zip@1.0.0\7zip-win-x64-a34pt\bin\7za.exe"
& $sevenZip x $electronZip "-o$stageDir" -y | Out-Null
if ($LASTEXITCODE -ne 0) { throw "7za failed extracting electron zip" }

$stagedElectron = Join-Path $stageDir "electron.exe"
$stagedHcut = Join-Path $stageDir "Hcut.exe"
Move-Item -LiteralPath $stagedElectron -Destination $stagedHcut -Force

# 3. Copy ONLY RT_VERSION (16), RT_ICON (3), and RT_GROUP_ICON (14) from stampedRefExe onto stagedHcut (NO ASAR integrity lock!)
Add-Type -TypeDefinition @"
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;

public static class PeResCopier {
    const uint LOAD_LIBRARY_AS_DATAFILE = 0x00000002;
    const uint LOAD_LIBRARY_AS_IMAGE_RESOURCE = 0x00000020;

    delegate bool EnumResNameProc(IntPtr hModule, IntPtr lpszType, IntPtr lpszName, IntPtr lParam);
    delegate bool EnumResLangProc(IntPtr hModule, IntPtr lpszType, IntPtr lpszName, ushort wIDLanguage, IntPtr lParam);

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern IntPtr LoadLibraryExW(string lpFileName, IntPtr hFile, uint dwFlags);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool FreeLibrary(IntPtr hModule);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern bool EnumResourceNamesW(IntPtr hModule, IntPtr lpszType, EnumResNameProc lpEnumFunc, IntPtr lParam);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern bool EnumResourceLanguagesW(IntPtr hModule, IntPtr lpszType, IntPtr lpszName, EnumResLangProc lpEnumFunc, IntPtr lParam);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern IntPtr FindResourceExW(IntPtr hModule, IntPtr lpType, IntPtr lpName, ushort wLanguage);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern IntPtr LoadResource(IntPtr hModule, IntPtr hResInfo);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern IntPtr LockResource(IntPtr hResData);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern uint SizeofResource(IntPtr hModule, IntPtr hResInfo);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern IntPtr BeginUpdateResourceW(string pFileName, bool bDeleteExistingResources);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern bool UpdateResourceW(IntPtr hUpdate, IntPtr lpType, IntPtr lpName, ushort wLanguage, IntPtr lpData, uint cbData);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool EndUpdateResourceW(IntPtr hUpdate, bool fDiscard);

    struct ResItem {
        public IntPtr Type;
        public IntPtr Name;
        public ushort Lang;
        public byte[] Data;
    }

    static bool IsIntResource(IntPtr p) {
        return ((ulong)p.ToInt64() >> 16) == 0;
    }

    public static int CopyVersionAndIcons(string srcExe, string dstExe) {
        IntPtr hSrc = LoadLibraryExW(srcExe, IntPtr.Zero, LOAD_LIBRARY_AS_DATAFILE | LOAD_LIBRARY_AS_IMAGE_RESOURCE);
        if (hSrc == IntPtr.Zero) throw new Exception("LoadLibraryExW failed: " + Marshal.GetLastWin32Error());
        var items = new List<ResItem>();
        try {
            // 3 = RT_ICON, 14 = RT_GROUP_ICON, 16 = RT_VERSION
            int[] types = new int[] { 3, 14, 16 };
            foreach (int t in types) {
                IntPtr pType = new IntPtr(t);
                var names = new List<IntPtr>();
                EnumResourceNamesW(hSrc, pType, (hm, lt, ln, lp) => {
                    if (IsIntResource(ln)) names.Add(ln);
                    return true;
                }, IntPtr.Zero);

                foreach (IntPtr pName in names) {
                    var langs = new List<ushort>();
                    EnumResourceLanguagesW(hSrc, pType, pName, (hm, lt, ln, lang, lp) => {
                        langs.Add(lang);
                        return true;
                    }, IntPtr.Zero);
                    foreach (ushort lang in langs) {
                        IntPtr hRes = FindResourceExW(hSrc, pType, pName, lang);
                        if (hRes == IntPtr.Zero) continue;
                        uint sz = SizeofResource(hSrc, hRes);
                        IntPtr hLoad = LoadResource(hSrc, hRes);
                        IntPtr ptr = LockResource(hLoad);
                        if (ptr == IntPtr.Zero || sz == 0) continue;
                        byte[] buf = new byte[sz];
                        Marshal.Copy(ptr, buf, 0, (int)sz);
                        items.Add(new ResItem { Type = pType, Name = pName, Lang = lang, Data = buf });
                    }
                }
            }
        } finally {
            FreeLibrary(hSrc);
        }

        // Also clear existing icons/version on dstExe for clean replacement
        IntPtr hDstRead = LoadLibraryExW(dstExe, IntPtr.Zero, LOAD_LIBRARY_AS_DATAFILE | LOAD_LIBRARY_AS_IMAGE_RESOURCE);
        var toDelete = new List<ResItem>();
        if (hDstRead != IntPtr.Zero) {
            try {
                int[] types = new int[] { 3, 14, 16 };
                foreach (int t in types) {
                    IntPtr pType = new IntPtr(t);
                    var names = new List<IntPtr>();
                    EnumResourceNamesW(hDstRead, pType, (hm, lt, ln, lp) => {
                        if (IsIntResource(ln)) names.Add(ln);
                        return true;
                    }, IntPtr.Zero);
                    foreach (IntPtr pName in names) {
                        EnumResourceLanguagesW(hDstRead, pType, pName, (hm, lt, ln, lang, lp) => {
                            toDelete.Add(new ResItem { Type = pType, Name = pName, Lang = lang });
                            return true;
                        }, IntPtr.Zero);
                    }
                }
            } finally {
                FreeLibrary(hDstRead);
            }
        }

        IntPtr hUpd = BeginUpdateResourceW(dstExe, false);
        if (hUpd == IntPtr.Zero) throw new Exception("BeginUpdateResourceW failed: " + Marshal.GetLastWin32Error());
        bool ok = false;
        try {
            foreach (var d in toDelete) {
                UpdateResourceW(hUpd, d.Type, d.Name, d.Lang, IntPtr.Zero, 0);
            }
            foreach (var it in items) {
                GCHandle pin = GCHandle.Alloc(it.Data, GCHandleType.Pinned);
                try {
                    if (!UpdateResourceW(hUpd, it.Type, it.Name, it.Lang, pin.AddrOfPinnedObject(), (uint)it.Data.Length)) {
                        throw new Exception("UpdateResourceW failed: " + Marshal.GetLastWin32Error());
                    }
                } finally {
                    pin.Free();
                }
            }
            ok = EndUpdateResourceW(hUpd, false);
            if (!ok) throw new Exception("EndUpdateResourceW failed: " + Marshal.GetLastWin32Error());
        } catch {
            if (!ok) EndUpdateResourceW(hUpd, true);
            throw;
        }
        return items.Count;
    }
}
"@

$copiedCount = [PeResCopier]::CopyVersionAndIcons($stampedRefExe, $stagedHcut)
Write-Output "Stamped PE resources count: $copiedCount"

# 4. Deploy clean Electron 40.9.3 runtime files into $liveDir (keeping data/, release/, resources/app/)
$runtimeFiles = @(
    "Hcut.exe",
    "chrome_100_percent.pak",
    "chrome_200_percent.pak",
    "d3dcompiler_47.dll",
    "ffmpeg.dll",
    "icudtl.dat",
    "libEGL.dll",
    "libGLESv2.dll",
    "LICENSE",
    "LICENSES.chromium.html",
    "resources.pak",
    "snapshot_blob.bin",
    "v8_context_snapshot.bin",
    "vk_swiftshader.dll",
    "vk_swiftshader_icd.json",
    "vulkan-1.dll"
)
foreach ($rf in $runtimeFiles) {
    $srcF = Join-Path $stageDir $rf
    if (Test-Path -LiteralPath $srcF) {
        Copy-Item -LiteralPath $srcF -Destination (Join-Path $liveDir $rf) -Force
    }
}
# Remove stale default_app.asar if any
$defaultAsar = Join-Path $liveDir "resources\default_app.asar"
if (Test-Path -LiteralPath $defaultAsar) { Remove-Item -LiteralPath $defaultAsar -Force }

# Sync locales cleanly
$srcLocales = Join-Path $stageDir "locales"
$dstLocales = Join-Path $liveDir "locales"
if (Test-Path -LiteralPath $srcLocales) {
    New-Item -ItemType Directory -Force -Path $dstLocales | Out-Null
    Copy-Item -Path "$srcLocales\*" -Destination $dstLocales -Force
}

# 5. Sync ALL updated Hcut-repo app source & compiled native_screen.exe into live resources/app/
Copy-Item -Path "$repoDir\src\*" -Destination (Join-Path $liveAppDir "src") -Recurse -Force
Copy-Item -Path "$repoDir\lib\native_screen.cs" -Destination (Join-Path $liveAppDir "lib\native_screen.cs") -Force
Copy-Item -Path "$repoDir\lib\native_screen.exe" -Destination (Join-Path $liveAppDir "lib\native_screen.exe") -Force
Copy-Item -Path "$repoDir\package.json" -Destination (Join-Path $liveAppDir "package.json") -Force
Copy-Item -Path "$repoDir\README.md" -Destination (Join-Path $liveDir "README.md") -Force

# 6. Clean temp staging directory
Remove-Item -Recurse -Force -LiteralPath (Join-Path $repoDir "tmp") -ErrorAction SilentlyContinue

# 7. Verify PE VersionInfo of BOTH live binaries!
$viMain = [System.Diagnostics.FileVersionInfo]::GetVersionInfo((Join-Path $liveDir "Hcut.exe"))
$viNative = [System.Diagnostics.FileVersionInfo]::GetVersionInfo((Join-Path $liveAppDir "lib\native_screen.exe"))
Write-Output ("LIVE Hcut.exe        -> Desc='{0}' Prod='{1}' Internal='{2}' Ver='{3}'" -f $viMain.FileDescription, $viMain.ProductName, $viMain.InternalName, $viMain.FileVersion)
Write-Output ("LIVE native_screen   -> Desc='{0}' Prod='{1}' Ver='{2}'" -f $viNative.FileDescription, $viNative.ProductName, $viNative.FileVersion)
