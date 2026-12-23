using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Imaging;
using System.Globalization;
using System.IO;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using Accessibility;

[assembly: AssemblyTitle("Hcut Native Helper")]
[assembly: AssemblyDescription("Hcut Native Screen Capture & Window Engine")]
[assembly: AssemblyProduct("Hcut")]
[assembly: AssemblyCompany("Hcut")]
[assembly: AssemblyVersion("1.2.7.0")]
[assembly: AssemblyFileVersion("1.2.7.0")]

class NativeScreen {
    delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);
    delegate bool MonitorEnumProc(IntPtr hMonitor, IntPtr hdcMonitor, ref RECT lprcMonitor, IntPtr dwData);

    [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr value);
    [DllImport("shcore.dll")] static extern int SetProcessDpiAwareness(int value);
    [DllImport("user32.dll")] static extern bool SetProcessDPIAware();

    [DllImport("user32.dll")] static extern bool EnumDisplayMonitors(IntPtr hdc, IntPtr lprcClip, MonitorEnumProc lpfnEnum, IntPtr dwData);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern bool GetMonitorInfoW(IntPtr hMonitor, ref MONITORINFOEX lpmi);
    [DllImport("user32.dll")] static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);
    [DllImport("user32.dll")] static extern bool EnumChildWindows(IntPtr hWndParent, EnumWindowsProc lpEnumFunc, IntPtr lParam);
    [DllImport("user32.dll")] static extern bool IsWindow(IntPtr hWnd);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr hWnd);
    [DllImport("user32.dll")] static extern bool IsIconic(IntPtr hWnd);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr hWnd, StringBuilder strText, int maxCount);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr hWnd, StringBuilder lpClassName, int nMaxCount);
    [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr hWnd, out RECT lpRect);
    [DllImport("user32.dll")] static extern bool GetClientRect(IntPtr hWnd, out RECT lpRect);
    [DllImport("user32.dll")] static extern bool ClientToScreen(IntPtr hWnd, ref POINT lpPoint);
    [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr hWnd, IntPtr hWndInsertAfter, int X, int Y, int cx, int cy, uint uFlags);
    [DllImport("user32.dll")] static extern IntPtr BeginDeferWindowPos(int nNumWindows);
    [DllImport("user32.dll")] static extern IntPtr DeferWindowPos(IntPtr hWinPosInfo, IntPtr hWnd, IntPtr hWndInsertAfter, int x, int y, int cx, int cy, uint uFlags);
    [DllImport("user32.dll")] static extern bool EndDeferWindowPos(IntPtr hWinPosInfo);
    [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
    [DllImport("user32.dll")] static extern int GetWindowLong(IntPtr hWnd, int nIndex);
    [DllImport("user32.dll")] static extern int SetWindowLong(IntPtr hWnd, int nIndex, int dwNewLong);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr hWnd);
    [DllImport("user32.dll")] static extern bool BringWindowToTop(IntPtr hWnd);
    [DllImport("user32.dll")] static extern bool AllowSetForegroundWindow(int dwProcessId);
    [DllImport("user32.dll")] static extern short GetAsyncKeyState(int vKey);
    [DllImport("user32.dll")] static extern uint MapVirtualKey(uint uCode, uint uMapType);
    [DllImport("kernel32.dll")] static extern uint GetCurrentThreadId();
    [DllImport("user32.dll")] static extern bool GetCursorPos(out POINT lpPoint);
    [DllImport("user32.dll")] static extern bool SetCursorPos(int X, int Y);
    [DllImport("user32.dll")] static extern IntPtr WindowFromPoint(POINT Point);
    [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr hwnd, uint gaFlags);
    [DllImport("user32.dll")] static extern bool PostMessage(IntPtr hWnd, uint Msg, IntPtr wParam, IntPtr lParam);
    [DllImport("user32.dll", SetLastError = true)] static extern uint SendInput(uint nInputs, INPUT[] pInputs, int cbSize);
    [DllImport("user32.dll")] static extern int SetWindowRgn(IntPtr hWnd, IntPtr hRgn, bool bRedraw);
    [DllImport("user32.dll")] static extern IntPtr GetDC(IntPtr hWnd);
    [DllImport("user32.dll")] static extern int ReleaseDC(IntPtr hWnd, IntPtr hDC);

    [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern ushort RegisterClassExW(ref WNDCLASSEX lpwcx);
    [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern IntPtr CreateWindowExW(uint dwExStyle, string lpClassName, string lpWindowName, uint dwStyle, int x, int y, int nWidth, int nHeight, IntPtr hWndParent, IntPtr hMenu, IntPtr hInstance, IntPtr lpParam);
    [DllImport("user32.dll")] static extern IntPtr DefWindowProcW(IntPtr hWnd, uint uMsg, IntPtr wParam, IntPtr lParam);
    [DllImport("user32.dll")] static extern int GetMessageW(out MSG lpMsg, IntPtr hWnd, uint wMsgFilterMin, uint wMsgFilterMax);
    [DllImport("user32.dll")] static extern bool TranslateMessage(ref MSG lpMsg);
    [DllImport("user32.dll")] static extern IntPtr DispatchMessageW(ref MSG lpMsg);
    [DllImport("user32.dll", SetLastError = true)] static extern bool PostThreadMessageW(uint idThread, uint Msg, IntPtr wParam, IntPtr lParam);
    [DllImport("user32.dll", SetLastError = true)] static extern UIntPtr SetTimer(IntPtr hWnd, UIntPtr nIDEvent, uint uElapse, IntPtr lpTimerFunc);
    [DllImport("user32.dll", SetLastError = true)] static extern bool KillTimer(IntPtr hWnd, UIntPtr uIDEvent);
    [DllImport("user32.dll", SetLastError = true)] static extern IntPtr SetWindowsHookExW(int idHook, LowLevelMouseProc lpfn, IntPtr hMod, uint dwThreadId);
    [DllImport("user32.dll", SetLastError = true)] static extern bool UnhookWindowsHookEx(IntPtr hhk);
    [DllImport("user32.dll")] static extern IntPtr CallNextHookEx(IntPtr hhk, int nCode, IntPtr wParam, IntPtr lParam);
    [DllImport("user32.dll", SetLastError = true)] static extern bool SystemParametersInfoW(uint uiAction, uint uiParam, out uint pvParam, uint fWinIni);
    [DllImport("user32.dll", SetLastError = true)] static extern bool RegisterRawInputDevices(RAWINPUTDEVICE[] pRawInputDevices, uint uiNumDevices, uint cbSize);
    [DllImport("user32.dll")] static extern uint GetRawInputData(IntPtr hRawInput, uint uiCommand, byte[] pData, ref uint pcbSize, uint cbSizeHeader);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern IntPtr GetModuleHandleW(string lpModuleName);

    [DllImport("gdi32.dll")] static extern IntPtr CreateCompatibleDC(IntPtr hdc);
    [DllImport("gdi32.dll")] static extern IntPtr CreateDIBSection(IntPtr hdc, ref BITMAPINFOHEADER pbmi, uint iUsage, out IntPtr ppvBits, IntPtr hSection, uint dwOffset);
    [DllImport("gdi32.dll")] static extern IntPtr SelectObject(IntPtr hdc, IntPtr hgdiobj);
    [DllImport("gdi32.dll")] static extern bool BitBlt(IntPtr hdcDest, int nXDest, int nYDest, int nWidth, int nHeight, IntPtr hdcSrc, int nXSrc, int nYSrc, int dwRop);
    [DllImport("gdi32.dll")] static extern bool GdiFlush();
    [DllImport("gdi32.dll")] static extern bool DeleteObject(IntPtr hObject);
    [DllImport("gdi32.dll")] static extern bool DeleteDC(IntPtr hdc);
    [DllImport("gdi32.dll")] static extern IntPtr CreateRectRgn(int nLeftRect, int nTopRect, int nRightRect, int nBottomRect);
    [DllImport("gdi32.dll")] static extern int CombineRgn(IntPtr hrgnDest, IntPtr hrgnSrc1, IntPtr hrgnSrc2, int fnCombineMode);

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern IntPtr CreateFileW(string lpFileName, uint dwDesiredAccess, uint dwShareMode, IntPtr lpSecurityAttributes, uint dwCreationDisposition, uint dwFlagsAndAttributes, IntPtr hTemplateFile);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern IntPtr CreateFileMappingW(IntPtr hFile, IntPtr lpFileMappingAttributes, uint flProtect, uint dwMaximumSizeHigh, uint dwMaximumSizeLow, string lpName);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern IntPtr MapViewOfFile(IntPtr hFileMappingObject, uint dwDesiredAccess, uint dwFileOffsetHigh, uint dwFileOffsetLow, UIntPtr dwNumberOfBytesToMap);
    [DllImport("kernel32.dll")] static extern bool UnmapViewOfFile(IntPtr lpBaseAddress);
    [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr hObject);
    [DllImport("kernel32.dll", EntryPoint = "RtlMoveMemory")] static extern void CopyMemory(IntPtr dest, IntPtr src, UIntPtr count);

    [DllImport("dwmapi.dll", EntryPoint = "DwmGetWindowAttribute")] static extern int DwmGetWindowFrame(IntPtr hwnd, int dwAttribute, out RECT pvAttribute, int cbAttribute);
    [DllImport("dwmapi.dll", EntryPoint = "DwmGetWindowAttribute")] static extern int DwmGetWindowCloaked(IntPtr hwnd, int dwAttribute, out int pvAttribute, int cbAttribute);
    [DllImport("dwmapi.dll", EntryPoint = "DwmSetWindowAttribute")] static extern int DwmSetIntAttribute(IntPtr hwnd, int dwAttribute, ref int pvAttribute, int cbAttribute);
    [DllImport("dwmapi.dll")] static extern int DwmFlush();

    [DllImport("oleacc.dll")] static extern int AccessibleObjectFromWindow(IntPtr hwnd, uint dwId, ref Guid riid, [MarshalAs(UnmanagedType.Interface)] out IAccessible ppvObject);
    [DllImport("ole32.dll")] static extern int RevokeDragDrop(IntPtr hwnd);

    [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
    [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X, Y; }

    delegate IntPtr WndProcDelegate(IntPtr hWnd, uint msg, IntPtr wParam, IntPtr lParam);
    delegate IntPtr LowLevelMouseProc(int nCode, IntPtr wParam, IntPtr lParam);

    [StructLayout(LayoutKind.Sequential)]
    struct MSLLHOOKSTRUCT {
        public POINT pt;
        public uint mouseData;
        public uint flags;
        public uint time;
        public IntPtr dwExtraInfo;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct MOUSEINPUT {
        public int dx;
        public int dy;
        public uint mouseData;
        public uint dwFlags;
        public uint time;
        public IntPtr dwExtraInfo;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct KEYBDINPUT {
        public ushort wVk;
        public ushort wScan;
        public uint dwFlags;
        public uint time;
        public IntPtr dwExtraInfo;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct HARDWAREINPUT {
        public uint uMsg;
        public ushort wParamL;
        public ushort wParamH;
    }

    [StructLayout(LayoutKind.Explicit)]
    struct INPUTUNION {
        [FieldOffset(0)] public MOUSEINPUT mi;
        [FieldOffset(0)] public KEYBDINPUT ki;
        [FieldOffset(0)] public HARDWAREINPUT hi;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct INPUT {
        public uint type;
        public INPUTUNION u;
    }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    struct WNDCLASSEX {
        public uint cbSize;
        public uint style;
        public WndProcDelegate lpfnWndProc;
        public int cbClsExtra;
        public int cbWndExtra;
        public IntPtr hInstance;
        public IntPtr hIcon;
        public IntPtr hCursor;
        public IntPtr hbrBackground;
        public string lpszMenuName;
        public string lpszClassName;
        public IntPtr hIconSm;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct MSG {
        public IntPtr hwnd;
        public uint message;
        public IntPtr wParam;
        public IntPtr lParam;
        public uint time;
        public POINT pt;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct RAWINPUTDEVICE {
        public ushort usUsagePage;
        public ushort usUsage;
        public uint dwFlags;
        public IntPtr hwndTarget;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct RAWINPUTHEADER {
        public uint dwType;
        public uint dwSize;
        public IntPtr hDevice;
        public IntPtr wParam;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct BITMAPINFOHEADER {
        public uint biSize;
        public int biWidth;
        public int biHeight;
        public ushort biPlanes;
        public ushort biBitCount;
        public uint biCompression;
        public uint biSizeImage;
        public int biXPelsPerMeter;
        public int biYPelsPerMeter;
        public uint biClrUsed;
        public uint biClrImportant;
    }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    struct MONITORINFOEX {
        public int cbSize;
        public RECT rcMonitor;
        public RECT rcWork;
        public uint dwFlags;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 32)]
        public string szDevice;
    }

    struct MonitorDesc {
        public string Device;
        public int X, Y, W, H;
        public bool Primary;
    }

    struct CachedHwnd {
        public IntPtr Hwnd;
        public RECT Bounds;
        public int TopZ;
        public string Title;
        public string Cls;
        public int Depth;
    }

    sealed class MonitorCaptureSlot : IDisposable {
        public int Index;
        public int W;
        public int H;
        public int TotalBytes;
        public string FilePath;
        public IntPtr HFile = new IntPtr(-1);
        public IntPtr HMap = IntPtr.Zero;
        public IntPtr PView = IntPtr.Zero;
        public IntPtr HdcMem = IntPtr.Zero;
        public IntPtr HDib = IntPtr.Zero;
        public IntPtr HOld = IntPtr.Zero;
        public IntPtr PpvBits = IntPtr.Zero;
        public bool DirectMappedSection = false;

        public void Dispose() {
            if (HOld != IntPtr.Zero && HdcMem != IntPtr.Zero) { SelectObject(HdcMem, HOld); HOld = IntPtr.Zero; }
            if (HDib != IntPtr.Zero) { DeleteObject(HDib); HDib = IntPtr.Zero; }
            if (HdcMem != IntPtr.Zero) { DeleteDC(HdcMem); HdcMem = IntPtr.Zero; }
            if (PView != IntPtr.Zero) { UnmapViewOfFile(PView); PView = IntPtr.Zero; }
            if (HMap != IntPtr.Zero) { CloseHandle(HMap); HMap = IntPtr.Zero; }
            if (HFile != new IntPtr(-1) && HFile != IntPtr.Zero) { CloseHandle(HFile); HFile = new IntPtr(-1); }
        }
    }

    static readonly Dictionary<int, MonitorCaptureSlot> s_slots = new Dictionary<int, MonitorCaptureSlot>();
    static readonly Dictionary<string, MonitorCaptureSlot> s_rectSlots = new Dictionary<string, MonitorCaptureSlot>(StringComparer.OrdinalIgnoreCase);
    static readonly HashSet<long> s_holeHwnds = new HashSet<long>();
    static List<CachedHwnd> s_lastTopHwnds = new List<CachedHwnd>();
    static List<CachedHwnd> s_lastHwnds = new List<CachedHwnd>();
    static readonly HashSet<long> s_slowAccHwnds = new HashSet<long>();
    static Guid IID_IAccessible = new Guid("618736E0-3C3D-11CF-810C-00AA00389B71");
    static long s_hwWheelSeq = 0;
    static long s_lastHwWheelDelta = 0;
    static long s_lastHwWheelTicks = 0;
    static WndProcDelegate s_rawWndProcKeepAlive = null;

    // Session-scoped WH_MOUSE_LL pure pass-through / excess-drop scroll governor state
    const int WH_MOUSE_LL = 14;
    const uint LLMHF_ANY_INJECTED = 0x00000003;
    const uint SPI_GETWHEELSCROLLLINES = 0x0068;
    const uint WM_TIMER = 0x0113;
    const uint WM_APP_GOV_START = 0x8001;
    const uint WM_APP_GOV_STOP = 0x8002;
    const uint WM_APP_GOV_RATE = 0x8003;
    const double GOV_WHEEL_DELTA = 120.0;
    const double GOV_BUCKET_CAP = 135.0; // 1.125x notch: single 120-notch passes at 0ms while blocking 2-notch Chromium fling bursts!

    static readonly long s_govWatchdogTicks = (Stopwatch.Frequency * 7) / 2; // 3.5s fail-open watchdog
    static readonly long s_govClampHysteresisTicks = (long)(Stopwatch.Frequency * 0.35);
    static uint s_govThreadId = 0;
    static readonly ManualResetEventSlim s_govThreadReady = new ManualResetEventSlim(false);
    static readonly AutoResetEvent s_govSyncDone = new AutoResetEvent(false);
    static LowLevelMouseProc s_mouseHookProcKeepAlive = null;
    static WndProcDelegate s_govQueueWndProcKeepAlive = null;
    static IntPtr s_hMouseHook = IntPtr.Zero;
    static UIntPtr s_govWatchdogTimerId = UIntPtr.Zero;

    // Cross-thread atomic governor state (all 64-bit values accessed strictly via Interlocked for AnyCPU 32/64-bit safety)
    static int s_govActive = 0;
    static int s_govHookInstalled = 0;
    static long s_govRateDeltaPerSec = 720;
    static long s_govTargetRectPacked = 0;
    static long s_govPanelRectPacked = 0;
    static long s_govLastHeartbeatTs = 0;
    static long s_govPassedDeltaAbs = 0;
    static long s_govPassedDeltaSigned = 0;
    static long s_govDroppedDeltaAbs = 0;
    static long s_govDroppedCount = 0;
    static long s_govLastDropTs = 0;
    static IntPtr s_govTargetHwnd = IntPtr.Zero;

    // Hook-thread-exclusive token bucket state (zero locks, zero races!)
    static double s_govTokens = GOV_WHEEL_DELTA;
    static long s_govLastRefillTs = 0;
    static double s_govActiveRate = 720.0;

    static bool IsBrowserOrWebSurfaceClass(string cls) {
        if (string.IsNullOrEmpty(cls)) return false;
        return cls == "Chrome_WidgetWin_1" ||
               cls == "Chrome_WidgetWin_0" ||
               cls == "Chrome_RenderWidgetHostHWND" ||
               cls == "Intermediate D3D Window" ||
               cls == "MozillaWindowClass" ||
               cls == "MozillaCompositorWindowClass" ||
               cls == "CefBrowserWindow";
    }

    // Zero-distortion Win32 SWP_NOSIZE drag state
    static IntPtr s_dragHwnd = IntPtr.Zero;
    static POINT s_dragCursor0 = new POINT();
    static RECT s_dragRect0 = new RECT();

    // Exact floating-point physical center anchor for zero-drift wheel zooming (no WS_THICKFRAME, no SWP_FRAMECHANGED)
    static IntPtr s_pinZoomHwnd = IntPtr.Zero;
    static double s_pinZoomCx = 0.0;
    static double s_pinZoomCy = 0.0;
    static RECT s_pinZoomLastRect = new RECT();

    const uint GENERIC_READ = 0x80000000;
    const uint GENERIC_WRITE = 0x40000000;
    const uint FILE_SHARE_READ = 0x00000001;
    const uint FILE_SHARE_WRITE = 0x00000002;
    const uint CREATE_ALWAYS = 2;
    const uint FILE_ATTRIBUTE_TEMPORARY = 0x00000100;
    const uint PAGE_READWRITE = 0x04;
    const uint FILE_MAP_ALL_ACCESS = 0x000F001F;
    const uint BMP_HEADER_OFFSET = 64;

    const uint OBJID_WINDOW = 0x00000000;
    const uint OBJID_CLIENT = 0xFFFFFFFC;
    const uint MONITORINFOF_PRIMARY = 1;
    const uint SWP_NOSIZE = 0x0001;
    const uint SWP_NOMOVE = 0x0002;
    const uint SWP_NOZORDER = 0x0004;
    const uint SWP_NOACTIVATE = 0x0010;
    const uint SWP_FRAMECHANGED = 0x0020;
    const uint SWP_SHOWWINDOW = 0x0040;
    static readonly IntPtr HWND_TOPMOST = new IntPtr(-1);
    const int SW_HIDE = 0;
    const int DWMWA_TRANSITIONS_FORCEDISABLED = 3;
    const int DWMWA_EXTENDED_FRAME_BOUNDS = 9;
    const int DWMWA_CLOAKED = 14;
    const int DWMWA_WINDOW_CORNER_PREFERENCE = 33;
    const int DWMWCP_DONOTROUND = 1;
    const int GWL_STYLE = -16;
    const int GWL_EXSTYLE = -20;
    const int WS_POPUP = unchecked((int)0x80000000);
    const int WS_CAPTION = 0x00C00000;
    const int WS_BORDER = 0x00800000;
    const int WS_DLGFRAME = 0x00400000;
    const int WS_THICKFRAME = 0x00040000;
    const int WS_SYSMENU = 0x00080000;
    const int WS_MINIMIZEBOX = 0x00020000;
    const int WS_MAXIMIZEBOX = 0x00010000;
    const int WS_EX_TRANSPARENT = 0x00000020;
    const int WS_EX_TOOLWINDOW = 0x00000080;
    const int WS_EX_WINDOWEDGE = 0x00000100;
    const int WS_EX_CLIENTEDGE = 0x00000200;
    const int WS_EX_NOACTIVATE = 0x08000000;
    const int SRCCOPY = 0x00CC0020;
    const int CAPTUREBLT = 0x40000000;

    static void EnablePerMonitorDpiV2() {
        try { if (SetProcessDpiAwarenessContext(new IntPtr(-4))) return; } catch {}
        try { if (SetProcessDpiAwareness(2) == 0) return; } catch {}
        try { SetProcessDPIAware(); } catch {}
    }

    static List<MonitorDesc> GetPhysicalMonitors() {
        var list = new List<MonitorDesc>();
        try {
            EnumDisplayMonitors(IntPtr.Zero, IntPtr.Zero, (IntPtr hMon, IntPtr hdc, ref RECT r, IntPtr data) => {
                var mi = new MONITORINFOEX();
                mi.cbSize = Marshal.SizeOf(typeof(MONITORINFOEX));
                if (GetMonitorInfoW(hMon, ref mi)) {
                    int w = mi.rcMonitor.Right - mi.rcMonitor.Left;
                    int h = mi.rcMonitor.Bottom - mi.rcMonitor.Top;
                    if (w > 0 && h > 0) {
                        list.Add(new MonitorDesc {
                            Device = mi.szDevice ?? "",
                            X = mi.rcMonitor.Left,
                            Y = mi.rcMonitor.Top,
                            W = w,
                            H = h,
                            Primary = (mi.dwFlags & MONITORINFOF_PRIMARY) != 0
                        });
                    }
                }
                return true;
            }, IntPtr.Zero);
        } catch {}
        return list;
    }

    static string JsonEscape(string s) {
        if (string.IsNullOrEmpty(s)) return "";
        var sb = new StringBuilder(s.Length + 8);
        foreach (char c in s) {
            if (c == '\\') sb.Append("\\\\");
            else if (c == '"') sb.Append("\\\"");
            else if (c < 0x20) sb.Append(' ');
            else sb.Append(c);
        }
        return sb.ToString();
    }

    static void WriteBmpHeader64(IntPtr basePtr, int w, int h, int pixelBytes, int totalBytes) {
        byte[] hdr = new byte[64];
        hdr[0] = (byte)'B';
        hdr[1] = (byte)'M';
        BitConverter.GetBytes(totalBytes).CopyTo(hdr, 2);
        BitConverter.GetBytes((int)BMP_HEADER_OFFSET).CopyTo(hdr, 10);
        BitConverter.GetBytes(40).CopyTo(hdr, 14);         // biSize
        BitConverter.GetBytes(w).CopyTo(hdr, 18);          // biWidth
        BitConverter.GetBytes(-h).CopyTo(hdr, 22);         // biHeight (negative = top-down!)
        BitConverter.GetBytes((short)1).CopyTo(hdr, 26);   // biPlanes
        BitConverter.GetBytes((short)32).CopyTo(hdr, 28);  // biBitCount = 32 (BGRA)
        BitConverter.GetBytes(0).CopyTo(hdr, 30);          // biCompression = BI_RGB
        BitConverter.GetBytes(pixelBytes).CopyTo(hdr, 34); // biSizeImage
        BitConverter.GetBytes(3780).CopyTo(hdr, 38);
        BitConverter.GetBytes(3780).CopyTo(hdr, 42);
        Marshal.Copy(hdr, 0, basePtr, 64);
    }

    static MonitorCaptureSlot EnsureSlot(int idx, int w, int h, string outDir, IntPtr hdcScreen) {
        MonitorCaptureSlot slot;
        if (s_slots.TryGetValue(idx, out slot)) {
            if (slot.W == w && slot.H == h && slot.HdcMem != IntPtr.Zero && slot.HDib != IntPtr.Zero && File.Exists(slot.FilePath)) {
                return slot;
            }
            slot.Dispose();
            s_slots.Remove(idx);
        }

        int pixelBytes = w * h * 4;
        int totalBytes = (int)BMP_HEADER_OFFSET + pixelBytes;
        string path = Path.Combine(outDir, string.Format(CultureInfo.InvariantCulture, "mon_slot_{0}_{1}x{2}.bmp", idx, w, h));

        var ns = new MonitorCaptureSlot { Index = idx, W = w, H = h, TotalBytes = totalBytes, FilePath = path };
        try {
            ns.HFile = CreateFileW(path, GENERIC_READ | GENERIC_WRITE, FILE_SHARE_READ | FILE_SHARE_WRITE, IntPtr.Zero, CREATE_ALWAYS, FILE_ATTRIBUTE_TEMPORARY, IntPtr.Zero);
            if (ns.HFile == new IntPtr(-1) || ns.HFile == IntPtr.Zero) { ns.Dispose(); return null; }

            ns.HMap = CreateFileMappingW(ns.HFile, IntPtr.Zero, PAGE_READWRITE, 0, (uint)totalBytes, null);
            if (ns.HMap == IntPtr.Zero) { ns.Dispose(); return null; }

            ns.PView = MapViewOfFile(ns.HMap, FILE_MAP_ALL_ACCESS, 0, 0, (UIntPtr)totalBytes);
            if (ns.PView == IntPtr.Zero) { ns.Dispose(); return null; }

            WriteBmpHeader64(ns.PView, w, h, pixelBytes, totalBytes);

            ns.HdcMem = CreateCompatibleDC(hdcScreen);
            var bmi = new BITMAPINFOHEADER {
                biSize = 40,
                biWidth = w,
                biHeight = -h,
                biPlanes = 1,
                biBitCount = 32,
                biCompression = 0,
                biSizeImage = (uint)pixelBytes
            };

            IntPtr bits;
            ns.HDib = CreateDIBSection(hdcScreen, ref bmi, 0, out bits, ns.HMap, BMP_HEADER_OFFSET);
            if (ns.HDib != IntPtr.Zero && bits != IntPtr.Zero) {
                ns.DirectMappedSection = true;
                ns.PpvBits = bits;
            } else {
                ns.HDib = CreateDIBSection(hdcScreen, ref bmi, 0, out bits, IntPtr.Zero, 0);
                if (ns.HDib == IntPtr.Zero || bits == IntPtr.Zero) { ns.Dispose(); return null; }
                ns.DirectMappedSection = false;
                ns.PpvBits = bits;
            }

            ns.HOld = SelectObject(ns.HdcMem, ns.HDib);
            s_slots[idx] = ns;
            return ns;
        } catch {
            ns.Dispose();
            return null;
        }
    }

    static MonitorCaptureSlot CaptureMonitorFast(int idx, MonitorDesc m, string outDir, IntPtr hdcScreen) {
        var slot = EnsureSlot(idx, m.W, m.H, outDir, hdcScreen);
        if (slot == null) return null;
        // Include CAPTUREBLT so layered/acrylic Windows Start Menus, popup menus, tooltips, tray flyouts & Paster pins are captured faithfully!
        if (!BitBlt(slot.HdcMem, 0, 0, m.W, m.H, hdcScreen, m.X, m.Y, SRCCOPY | CAPTUREBLT)) {
            if (!BitBlt(slot.HdcMem, 0, 0, m.W, m.H, hdcScreen, m.X, m.Y, SRCCOPY)) {
                return null;
            }
        }
        GdiFlush();
        if (!slot.DirectMappedSection) {
            CopyMemory(new IntPtr(slot.PView.ToInt64() + BMP_HEADER_OFFSET), slot.PpvBits, (UIntPtr)(m.W * m.H * 4));
        }
        return slot;
    }

    static bool RectContainsRect(RECT outer, RECT inner) {
        return outer.Left <= inner.Left && outer.Top <= inner.Top && outer.Right >= inner.Right && outer.Bottom >= inner.Bottom;
    }

    static List<CachedHwnd> CollectTopLevelWindows(uint ignorePid, out List<string> rectJsonList) {
        var topList = new List<CachedHwnd>();
        var jsons = new List<string>();
        int zOrder = 0;
        try {
            EnumWindows((hWnd, lParam) => {
                if (!IsWindowVisible(hWnd) || IsIconic(hWnd)) return true;

                uint pid;
                GetWindowThreadProcessId(hWnd, out pid);

                int cloaked = 0;
                if (DwmGetWindowCloaked(hWnd, DWMWA_CLOAKED, out cloaked, 4) == 0 && cloaked != 0) return true;

                int exStyle = GetWindowLong(hWnd, GWL_EXSTYLE);
                if ((exStyle & WS_EX_TRANSPARENT) != 0) return true;

                var sbTitle = new StringBuilder(256);
                GetWindowText(hWnd, sbTitle, 256);
                string topTitle = sbTitle.ToString();

                // Skip our own Snipper overlays, but ALLOW snapping to visible Paster pins so layered captures work seamlessly!
                if (ignorePid != 0 && pid == ignorePid) {
                    if (topTitle != "Paster - Hcut") return true;
                }
                if (topTitle.Contains("Snipper - Hcut") || topTitle.Contains("SnipastePlus")) return true;

                var sbClass = new StringBuilder(128);
                GetClassName(hWnd, sbClass, 128);
                string cls = sbClass.ToString();
                if (cls == "Windows.UI.Core.CoreWindow") {
                    // Keep visible Windows Start Menu / Search / Quick Settings / Notification flyouts,
                    // skip invisible text-input hosts and blank shell overlays.
                    if (topTitle == "Windows Input Experience" ||
                        topTitle == "Microsoft Text Input Application" ||
                        topTitle == "Windows Shell Experience Host" ||
                        string.IsNullOrEmpty(topTitle)) return true;
                }

                RECT topRect;
                if (DwmGetWindowFrame(hWnd, DWMWA_EXTENDED_FRAME_BOUNDS, out topRect, 16) != 0) {
                    GetWindowRect(hWnd, out topRect);
                }
                int tw = topRect.Right - topRect.Left;
                int th = topRect.Bottom - topRect.Top;
                if (tw < 12 || th < 12) return true;

                int currentTopZ = zOrder++;
                var item = new CachedHwnd { Hwnd = hWnd, Bounds = topRect, TopZ = currentTopZ, Title = topTitle, Cls = cls, Depth = 0 };
                topList.Add(item);

                if (cls != "Progman" && cls != "WorkerW") {
                    jsons.Add(string.Format(
                        CultureInfo.InvariantCulture,
                        "{{\"z\":{0},\"depth\":0,\"x\":{1},\"y\":{2},\"w\":{3},\"h\":{4},\"title\":\"{5}\",\"cls\":\"{6}\"}}",
                        currentTopZ, topRect.Left, topRect.Top, tw, th, JsonEscape(topTitle), JsonEscape(cls)
                    ));
                }
                return true;
            }, IntPtr.Zero);
        } catch {}

        rectJsonList = jsons;
        return topList;
    }

    static string BuildFullWindowsWithChildrenJson(uint ignorePid) {
        long t0 = DateTime.UtcNow.Ticks;
        List<string> dummy;
        var tops = s_lastTopHwnds.Count > 0 ? s_lastTopHwnds : CollectTopLevelWindows(ignorePid, out dummy);

        var rectJsonList = new List<string>();
        var mergedHwnds = new List<CachedHwnd>();
        var opaqueCovers = new List<RECT>();
        int inspectedChildrenCount = 0;

        for (int i = 0; i < tops.Count; i++) {
            var top = tops[i];
            int tw = top.Bounds.Right - top.Bounds.Left;
            int th = top.Bounds.Bottom - top.Bounds.Top;

            bool occluded = false;
            for (int k = 0; k < opaqueCovers.Count; k++) {
                if (RectContainsRect(opaqueCovers[k], top.Bounds)) { occluded = true; break; }
            }

            if (!occluded && inspectedChildrenCount < 14 && top.Cls != "Progman" && top.Cls != "WorkerW") {
                inspectedChildrenCount++;
                var children = new List<CachedHwnd>();
                try {
                    EnumChildWindows(top.Hwnd, (hChild, lChild) => {
                        if (children.Count >= 90) return false;
                        if (!IsWindowVisible(hChild)) return true;
                        var sbChildCls = new StringBuilder(96);
                        GetClassName(hChild, sbChildCls, 96);
                        string cCls = sbChildCls.ToString();
                        if (cCls == "Intermediate D3D Window" || cCls == "Static") return true;
                        RECT cr;
                        if (!GetWindowRect(hChild, out cr)) return true;
                        int x0 = Math.Max(top.Bounds.Left, cr.Left);
                        int y0 = Math.Max(top.Bounds.Top, cr.Top);
                        int x1 = Math.Min(top.Bounds.Right, cr.Right);
                        int y1 = Math.Min(top.Bounds.Bottom, cr.Bottom);
                        int cw = x1 - x0;
                        int ch = y1 - y0;
                        if (cw < 8 || ch < 8) return true;
                        if (cw == tw && ch == th) return true;
                        children.Add(new CachedHwnd {
                            Hwnd = hChild,
                            Bounds = new RECT { Left = x0, Top = y0, Right = x1, Bottom = y1 },
                            TopZ = top.TopZ,
                            Title = top.Title,
                            Cls = string.IsNullOrEmpty(cCls) ? "child" : cCls,
                            Depth = 1
                        });
                        return true;
                    }, IntPtr.Zero);
                } catch {}

                children.Sort((a, b) => {
                    long areaA = (long)(a.Bounds.Right - a.Bounds.Left) * (a.Bounds.Bottom - a.Bounds.Top);
                    long areaB = (long)(b.Bounds.Right - b.Bounds.Left) * (b.Bounds.Bottom - b.Bounds.Top);
                    return areaA.CompareTo(areaB);
                });

                foreach (var ch in children) {
                    mergedHwnds.Add(ch);
                    int cw = ch.Bounds.Right - ch.Bounds.Left;
                    int chh = ch.Bounds.Bottom - ch.Bounds.Top;
                    rectJsonList.Add(string.Format(
                        CultureInfo.InvariantCulture,
                        "{{\"z\":{0},\"depth\":1,\"x\":{1},\"y\":{2},\"w\":{3},\"h\":{4},\"title\":\"{5}\",\"cls\":\"{6}\"}}",
                        top.TopZ, ch.Bounds.Left, ch.Bounds.Top, cw, chh, JsonEscape(top.Title), JsonEscape(ch.Cls)
                    ));
                }
            }

            mergedHwnds.Add(top);
            if (top.Cls != "Progman" && top.Cls != "WorkerW") {
                rectJsonList.Add(string.Format(
                    CultureInfo.InvariantCulture,
                    "{{\"z\":{0},\"depth\":0,\"x\":{1},\"y\":{2},\"w\":{3},\"h\":{4},\"title\":\"{5}\",\"cls\":\"{6}\"}}",
                    top.TopZ, top.Bounds.Left, top.Bounds.Top, tw, th, JsonEscape(top.Title), JsonEscape(top.Cls)
                ));
                opaqueCovers.Add(top.Bounds);
            }
        }

        s_lastHwnds = mergedHwnds;
        double elapsedMs = (DateTime.UtcNow.Ticks - t0) / 10000.0;
        return string.Format(
            CultureInfo.InvariantCulture,
            "{{\"ok\":true,\"elapsedMs\":{0:F1},\"windows\":[{1}]}}",
            elapsedMs, string.Join(",", rectJsonList)
        );
    }

    static string CaptureSnapshot(string outDir, uint ignorePid, bool fastOnly) {
        Directory.CreateDirectory(outDir);
        long t0 = DateTime.UtcNow.Ticks;

        POINT cursor = new POINT();
        bool cursorOk = false;
        try { cursorOk = GetCursorPos(out cursor); } catch {}

        var monJsonList = new List<string>();
        var monitors = GetPhysicalMonitors();
        IntPtr hdcScreen = GetDC(IntPtr.Zero);
        try {
            for (int i = 0; i < monitors.Count; i++) {
                var m = monitors[i];
                MonitorCaptureSlot slot = hdcScreen != IntPtr.Zero ? CaptureMonitorFast(i, m, outDir, hdcScreen) : null;
                string bmpPath = slot != null ? slot.FilePath : "";
                int totalBytes = slot != null ? slot.TotalBytes : 0;
                monJsonList.Add(string.Format(
                    CultureInfo.InvariantCulture,
                    "{{\"index\":{0},\"device\":\"{1}\",\"x\":{2},\"y\":{3},\"w\":{4},\"h\":{5},\"primary\":{6},\"bmp\":\"{7}\",\"rawBytes\":{8},\"directMap\":{9}}}",
                    i, JsonEscape(m.Device), m.X, m.Y, m.W, m.H, m.Primary ? "true" : "false",
                    JsonEscape(bmpPath), totalBytes, (slot != null && slot.DirectMappedSection) ? "true" : "false"
                ));
            }
        } finally {
            if (hdcScreen != IntPtr.Zero) ReleaseDC(IntPtr.Zero, hdcScreen);
        }

        List<string> topRectJsons;
        var tops = CollectTopLevelWindows(ignorePid, out topRectJsons);
        s_lastTopHwnds = tops;
        s_lastHwnds = tops;
        s_slowAccHwnds.Clear();

        if (!fastOnly) {
            // Full mode (--once or legacy capture): include child windows synchronously
            BuildFullWindowsWithChildrenJson(ignorePid);
        }

        double elapsedMs = (DateTime.UtcNow.Ticks - t0) / 10000.0;
        return string.Format(
            CultureInfo.InvariantCulture,
            "{{\"ok\":true,\"elapsedMs\":{0:F1},\"cursorOk\":{1},\"cursor\":{{\"x\":{2},\"y\":{3}}},\"monitors\":[{4}],\"windows\":[{5}]}}",
            elapsedMs, cursorOk ? "true" : "false", cursor.X, cursor.Y, string.Join(",", monJsonList), string.Join(",", topRectJsons)
        );
    }

    static string QueryAccessibleAt(int px, int py) {
        long tAcc0 = DateTime.UtcNow.Ticks;
        IntPtr targetHwnd = IntPtr.Zero;
        try {
            RECT clipBounds = new RECT();
            string targetCls = "";
            int targetTopZ = -1;
            foreach (var item in s_lastHwnds) {
                if (px >= item.Bounds.Left && px < item.Bounds.Right && py >= item.Bounds.Top && py < item.Bounds.Bottom) {
                    targetHwnd = item.Hwnd;
                    clipBounds = item.Bounds;
                    targetCls = item.Cls ?? "";
                    targetTopZ = item.TopZ;
                    break;
                }
            }
            if (targetHwnd == IntPtr.Zero) return "{\"ok\":false}";

            // CRITICAL: Never invoke synchronous cross-process IAccessible COM marshaling on Chromium / ego-browser / Firefox surfaces!
            // When browser AXTree is active (e.g. ego-browser Agent Control on heavy pages like X.com), oleacc.dll stalls both processes for 100-1500ms!
            if (IsBrowserOrWebSurfaceClass(targetCls) || s_slowAccHwnds.Contains(targetHwnd.ToInt64())) {
                return "{\"ok\":false,\"skipped\":true}";
            }
            if (targetTopZ >= 0) {
                for (int i = 0; i < s_lastTopHwnds.Count; i++) {
                    if (s_lastTopHwnds[i].TopZ == targetTopZ) {
                        if (IsBrowserOrWebSurfaceClass(s_lastTopHwnds[i].Cls)) {
                            return "{\"ok\":false,\"skipped\":true}";
                        }
                        break;
                    }
                }
            }

            IAccessible acc;
            if (AccessibleObjectFromWindow(targetHwnd, OBJID_CLIENT, ref IID_IAccessible, out acc) != 0 || acc == null) {
                if (AccessibleObjectFromWindow(targetHwnd, OBJID_WINDOW, ref IID_IAccessible, out acc) != 0 || acc == null) {
                    return "{\"ok\":false}";
                }
            }

            if (DateTime.UtcNow.Ticks - tAcc0 > 180000) {
                s_slowAccHwnds.Add(targetHwnd.ToInt64());
                return "{\"ok\":false,\"timeout\":true}";
            }

            IAccessible curAcc = acc;
            object curChild = 0;
            for (int depth = 0; depth < 6; depth++) {
                if (DateTime.UtcNow.Ticks - tAcc0 > 180000) {
                    s_slowAccHwnds.Add(targetHwnd.ToInt64());
                    break;
                }
                object hit = null;
                try { hit = curAcc.accHitTest(px, py); } catch { break; }
                if (hit == null) break;
                if (hit is IAccessible) {
                    curAcc = (IAccessible)hit;
                    curChild = 0;
                } else if (hit is int) {
                    int cid = (int)hit;
                    curChild = cid;
                    if (cid == 0) break;
                    try {
                        object disp = curAcc.get_accChild(cid);
                        if (disp is IAccessible) {
                            curAcc = (IAccessible)disp;
                            curChild = 0;
                            continue;
                        }
                    } catch {}
                    break;
                } else {
                    break;
                }
            }

            int ax, ay, aw, ah;
            curAcc.accLocation(out ax, out ay, out aw, out ah, curChild);
            if (DateTime.UtcNow.Ticks - tAcc0 > 220000) {
                s_slowAccHwnds.Add(targetHwnd.ToInt64());
            }
            int x0 = Math.Max(clipBounds.Left, ax);
            int y0 = Math.Max(clipBounds.Top, ay);
            int x1 = Math.Min(clipBounds.Right, ax + aw);
            int y1 = Math.Min(clipBounds.Bottom, ay + ah);
            int fw = x1 - x0;
            int fh = y1 - y0;
            if (fw >= 6 && fh >= 6) {
                return string.Format(
                    CultureInfo.InvariantCulture,
                    "{{\"ok\":true,\"x\":{0},\"y\":{1},\"w\":{2},\"h\":{3}}}",
                    x0, y0, fw, fh
                );
            }
        } catch {
            if (targetHwnd != IntPtr.Zero && DateTime.UtcNow.Ticks - tAcc0 > 220000) {
                s_slowAccHwnds.Add(targetHwnd.ToInt64());
            }
        }
        return "{\"ok\":false}";
    }

    static string DisableDwmTransitions(long hwndVal) {
        try {
            IntPtr hwnd = new IntPtr(hwndVal);
            int disable = 1;
            int hr = DwmSetIntAttribute(hwnd, DWMWA_TRANSITIONS_FORCEDISABLED, ref disable, 4);
            return "{\"ok\":true,\"hr\":" + hr + "}";
        } catch (Exception ex) {
            return "{\"ok\":false,\"error\":\"" + JsonEscape(ex.Message) + "\"}";
        }
    }

    // Strips Electron's WS_CAPTION/WS_THICKFRAME and sets pure WS_POPUP + WS_EX_TOOLWINDOW
    // so Windows 11 udwm.dll NEVER plays 180ms Zoom/Fade open/close animations!
    static string ApplyZeroAnimPopupStyle(long hwndVal, bool noRoundCorners) {
        try {
            IntPtr hwnd = new IntPtr(hwndVal);
            int style = GetWindowLong(hwnd, GWL_STYLE);
            int newStyle = (style & ~(WS_CAPTION | WS_BORDER | WS_DLGFRAME | WS_THICKFRAME | WS_SYSMENU | WS_MINIMIZEBOX | WS_MAXIMIZEBOX)) | WS_POPUP;
            SetWindowLong(hwnd, GWL_STYLE, newStyle);

            int exStyle = GetWindowLong(hwnd, GWL_EXSTYLE);
            int newEx = (exStyle & ~(WS_EX_WINDOWEDGE | WS_EX_CLIENTEDGE)) | WS_EX_TOOLWINDOW;
            SetWindowLong(hwnd, GWL_EXSTYLE, newEx);

            int disable = 1;
            DwmSetIntAttribute(hwnd, DWMWA_TRANSITIONS_FORCEDISABLED, ref disable, 4);
            if (noRoundCorners) {
                int dontRound = DWMWCP_DONOTROUND;
                DwmSetIntAttribute(hwnd, DWMWA_WINDOW_CORNER_PREFERENCE, ref dontRound, 4);
                // Revoke OLE DropTarget on Snipper + child HWNDs so parked 1px corner never intercepts system file drag-and-drop!
                try {
                    RevokeDragDrop(hwnd);
                    EnumChildWindows(hwnd, (hc, lp) => { try { RevokeDragDrop(hc); } catch {} return true; }, IntPtr.Zero);
                } catch {}
            }
            SetWindowPos(hwnd, IntPtr.Zero, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE | SWP_FRAMECHANGED);
            return "{\"ok\":true}";
        } catch (Exception ex) {
            return "{\"ok\":false,\"error\":\"" + JsonEscape(ex.Message) + "\"}";
        }
    }

    // Atomic single-VSync multi-monitor teleport + Snipaste native AttachThreadInput focus!
    // Window is ALREADY WS_VISIBLE -> NEVER pass SWP_SHOWWINDOW so Windows 11 udwm.dll NEVER fires EVENT_OBJECT_SHOW animation!
    static string AtomicShowSnippers(long focusHwndVal, string spec) {
        try {
            var entries = (spec ?? "").Split(new char[] { ';' }, StringSplitOptions.RemoveEmptyEntries);
            IntPtr hdwp = BeginDeferWindowPos(entries.Length);
            foreach (var item in entries) {
                var f = item.Split(',');
                if (f.Length < 5) continue;
                IntPtr h = new IntPtr(long.Parse(f[0]));
                int x = int.Parse(f[1]);
                int y = int.Parse(f[2]);
                int w = int.Parse(f[3]);
                int hh = int.Parse(f[4]);

                int ex = GetWindowLong(h, GWL_EXSTYLE);
                int clearedEx = ex & ~(WS_EX_NOACTIVATE | WS_EX_TRANSPARENT);
                if (clearedEx != ex) {
                    SetWindowLong(h, GWL_EXSTYLE, clearedEx);
                }

                RECT cur;
                bool sameSize = GetWindowRect(h, out cur) && (cur.Right - cur.Left == w) && (cur.Bottom - cur.Top == hh);
                uint flags = SWP_NOACTIVATE | (sameSize ? SWP_NOSIZE : 0);

                if (hdwp != IntPtr.Zero) {
                    hdwp = DeferWindowPos(hdwp, h, HWND_TOPMOST, x, y, w, hh, flags);
                } else {
                    SetWindowPos(h, HWND_TOPMOST, x, y, w, hh, flags);
                }
            }
            if (hdwp != IntPtr.Zero) EndDeferWindowPos(hdwp);

            if (focusHwndVal != 0) {
                IntPtr focusHwnd = new IntPtr(focusHwndVal);
                try { AllowSetForegroundWindow(-1); } catch {}
                // Never call AttachThreadInput across processes: merging Win32 input queues clones stale
                // afKeyState modifier bits (e.g. VK_CONTROL / VK_MENU) between threads and latches keys down.
                BringWindowToTop(focusHwnd);
                SetForegroundWindow(focusHwnd);
            }

            // Re-assert HWND_TOPMOST on every Snipper strictly AFTER foreground switch so Shell_TrayWnd (Taskbar) stays below!
            foreach (var item in entries) {
                var f = item.Split(',');
                if (f.Length < 1) continue;
                IntPtr h = new IntPtr(long.Parse(f[0]));
                SetWindowPos(h, HWND_TOPMOST, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE);
            }
            return "{\"ok\":true}";
        } catch (Exception ex) {
            return "{\"ok\":false,\"error\":\"" + JsonEscape(ex.Message) + "\"}";
        }
    }

    static void AtomicParkSnippersNoReply(string spec) {
        try {
            var entries = (spec ?? "").Split(new char[] { ';' }, StringSplitOptions.RemoveEmptyEntries);
            IntPtr hdwp = BeginDeferWindowPos(entries.Length);
            foreach (var item in entries) {
                var f = item.Split(',');
                if (f.Length < 5) continue;
                IntPtr h = new IntPtr(long.Parse(f[0]));
                int x = int.Parse(f[1]);
                int y = int.Parse(f[2]);
                int w = int.Parse(f[3]);
                int hh = int.Parse(f[4]);

                int ex = GetWindowLong(h, GWL_EXSTYLE);
                SetWindowLong(h, GWL_EXSTYLE, ex | WS_EX_NOACTIVATE);
                if (s_holeHwnds.Contains(h.ToInt64())) {
                    try { SetWindowRgn(h, IntPtr.Zero, false); } catch {}
                    s_holeHwnds.Remove(h.ToInt64());
                }

                RECT cur;
                bool sameSize = GetWindowRect(h, out cur) && (cur.Right - cur.Left == w) && (cur.Bottom - cur.Top == hh);
                uint flags = SWP_NOZORDER | SWP_NOACTIVATE | (sameSize ? SWP_NOSIZE : 0);

                if (hdwp != IntPtr.Zero) {
                    hdwp = DeferWindowPos(hdwp, h, IntPtr.Zero, x, y, w, hh, flags);
                } else {
                    SetWindowPos(h, IntPtr.Zero, x, y, w, hh, flags);
                }
            }
            if (hdwp != IntPtr.Zero) EndDeferWindowPos(hdwp);
        } catch {}
    }

    static void ReassertTopmostNoReply(string spec) {
        try {
            var entries = (spec ?? "").Split(new char[] { ';' }, StringSplitOptions.RemoveEmptyEntries);
            foreach (var item in entries) {
                long hv;
                if (long.TryParse(item, out hv) && hv != 0) {
                    IntPtr h = new IntPtr(hv);
                    SetWindowPos(h, HWND_TOPMOST, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE);
                    BringWindowToTop(h);
                }
            }
        } catch {}
    }

    static bool NudgeWindowPhysical(long hwndVal, int dx, int dy) {
        try {
            IntPtr hwnd = new IntPtr(hwndVal);
            InvalidatePinZoomAnchor(hwnd);
            RECT r;
            if (!GetWindowRect(hwnd, out r)) return false;
            return SetWindowPos(hwnd, IntPtr.Zero, r.Left + dx, r.Top + dy, 0, 0, SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE);
        } catch {
            return false;
        }
    }

    static string FlushDwmSync() {
        try {
            DwmFlush();
            return "{\"ok\":true}";
        } catch {
            return "{\"ok\":true}";
        }
    }

    static string GetWindowPhysicalRectJson(long hwndVal) {
        try {
            IntPtr hwnd = new IntPtr(hwndVal);
            RECT r;
            if (!GetWindowRect(hwnd, out r)) return "{\"ok\":false}";
            RECT cr = new RECT();
            GetClientRect(hwnd, out cr);
            POINT co = new POINT();
            ClientToScreen(hwnd, ref co);
            POINT c = new POINT();
            GetCursorPos(out c);
            return string.Format(
                CultureInfo.InvariantCulture,
                "{{\"ok\":true,\"x\":{0},\"y\":{1},\"w\":{2},\"h\":{3},\"clientX\":{4},\"clientY\":{5},\"cw\":{6},\"ch\":{7},\"cx\":{8},\"cy\":{9}}}",
                r.Left, r.Top, r.Right - r.Left, r.Bottom - r.Top, co.X, co.Y, cr.Right - cr.Left, cr.Bottom - cr.Top, c.X, c.Y
            );
        } catch (Exception ex) {
            return "{\"ok\":false,\"error\":\"" + JsonEscape(ex.Message) + "\"}";
        }
    }

    static void InvalidatePinZoomAnchor(IntPtr hwnd) {
        if (s_pinZoomHwnd == hwnd) {
            s_pinZoomHwnd = IntPtr.Zero;
        }
    }

    static bool MoveWindowNoSize(long hwndVal, int physX, int physY) {
        try {
            IntPtr hwnd = new IntPtr(hwndVal);
            InvalidatePinZoomAnchor(hwnd);
            return SetWindowPos(hwnd, IntPtr.Zero, physX, physY, 0, 0, SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE);
        } catch {
            return false;
        }
    }

    static string SetWindowPhysicalBounds(long hwndVal, int x, int y, int w, int h) {
        try {
            IntPtr hwnd = new IntPtr(hwndVal);
            InvalidatePinZoomAnchor(hwnd);
            bool ok = SetWindowPos(hwnd, HWND_TOPMOST, x, y, w, h, SWP_NOACTIVATE);
            RECT r;
            if (GetWindowRect(hwnd, out r)) {
                return string.Format(
                    CultureInfo.InvariantCulture,
                    "{{\"ok\":{0},\"x\":{1},\"y\":{2},\"w\":{3},\"h\":{4}}}",
                    ok ? "true" : "false", r.Left, r.Top, r.Right - r.Left, r.Bottom - r.Top
                );
            }
            return ok ? "{\"ok\":true}" : "{\"ok\":false}";
        } catch (Exception ex) {
            return "{\"ok\":false,\"error\":\"" + JsonEscape(ex.Message) + "\"}";
        }
    }

    static void SetTopmostBoundsNoReply(long hwndVal, int x, int y, int w, int h) {
        try {
            IntPtr hwnd = new IntPtr(hwndVal);
            InvalidatePinZoomAnchor(hwnd);
            SetWindowPos(hwnd, IntPtr.Zero, x, y, w, h, SWP_NOZORDER | SWP_NOACTIVATE);
        } catch {}
    }

    static void ResizePinAnchoredNoReply(long hwndVal, int w, int h, bool anchorCenter) {
        try {
            IntPtr hwnd = new IntPtr(hwndVal);
            int targetW = Math.Max(40, w);
            int targetH = Math.Max(40, h);
            RECT r;
            if (!GetWindowRect(hwnd, out r)) return;
            int nx = r.Left;
            int ny = r.Top;
            if (anchorCenter) {
                bool sameAnchor = s_pinZoomHwnd == hwnd &&
                    r.Left == s_pinZoomLastRect.Left &&
                    r.Top == s_pinZoomLastRect.Top &&
                    r.Right == s_pinZoomLastRect.Right &&
                    r.Bottom == s_pinZoomLastRect.Bottom;
                if (!sameAnchor) {
                    s_pinZoomHwnd = hwnd;
                    s_pinZoomCx = (r.Left + r.Right) * 0.5;
                    s_pinZoomCy = (r.Top + r.Bottom) * 0.5;
                }
                nx = (int)Math.Round(s_pinZoomCx - targetW * 0.5);
                ny = (int)Math.Round(s_pinZoomCy - targetH * 0.5);
            } else {
                InvalidatePinZoomAnchor(hwnd);
            }
            if (SetWindowPos(hwnd, IntPtr.Zero, nx, ny, targetW, targetH, SWP_NOZORDER | SWP_NOACTIVATE) && anchorCenter) {
                RECT actual;
                if (GetWindowRect(hwnd, out actual)) {
                    s_pinZoomLastRect = actual;
                } else {
                    s_pinZoomLastRect.Left = nx;
                    s_pinZoomLastRect.Top = ny;
                    s_pinZoomLastRect.Right = nx + targetW;
                    s_pinZoomLastRect.Bottom = ny + targetH;
                }
            }
        } catch {}
    }

    static void BeginDragNoReply(long hwndVal) {
        try {
            IntPtr hwnd = new IntPtr(hwndVal);
            InvalidatePinZoomAnchor(hwnd);
            RECT r;
            POINT c;
            if (GetWindowRect(hwnd, out r) && GetCursorPos(out c)) {
                s_dragHwnd = hwnd;
                s_dragRect0 = r;
                s_dragCursor0 = c;
            }
        } catch {}
    }

    static void StepDragNoReply(long hwndVal) {
        try {
            IntPtr hwnd = new IntPtr(hwndVal);
            if (s_dragHwnd != hwnd) return;
            POINT cur;
            if (!GetCursorPos(out cur)) return;
            int nx = s_dragRect0.Left + (cur.X - s_dragCursor0.X);
            int ny = s_dragRect0.Top + (cur.Y - s_dragCursor0.Y);
            SetWindowPos(hwnd, IntPtr.Zero, nx, ny, 0, 0, SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE);
        } catch {}
    }

    static void EndDragNoReply(long hwndVal) {
        if (s_dragHwnd == new IntPtr(hwndVal)) {
            s_dragHwnd = IntPtr.Zero;
        }
    }

    const uint INPUT_KEYBOARD = 1;
    const ushort VK_LSHIFT = 0xA0;
    const ushort VK_RSHIFT = 0xA1;
    const ushort VK_LCONTROL = 0xA2;
    const ushort VK_LMENU = 0xA4;
    const ushort VK_RMENU = 0xA5;
    const ushort VK_C = 0x43;
    const uint KEYEVENTF_EXTENDEDKEY = 0x0001;
    const uint KEYEVENTF_KEYUP = 0x0002;

    static INPUT MakeKeyInput(ushort vk, bool keyUp) {
        uint flags = (vk == VK_RMENU) ? KEYEVENTF_EXTENDEDKEY : 0u;
        if (keyUp) flags |= KEYEVENTF_KEYUP;
        INPUT inp = new INPUT();
        inp.type = INPUT_KEYBOARD;
        inp.u.ki.wVk = vk;
        inp.u.ki.wScan = (ushort)MapVirtualKey(vk, 0);
        inp.u.ki.dwFlags = flags;
        inp.u.ki.time = 0;
        inp.u.ki.dwExtraInfo = IntPtr.Zero;
        return inp;
    }

    // Architecture-neutral AnyCPU Ctrl+C synthesizer for global Select-to-Search (works natively on both x64 and ARM64!)
    // Uses atomic SendInput + try/finally so VK_LCONTROL is guaranteed released even on interruption.
    static string SendCopyShortcutJson() {
        int inputSize = Marshal.SizeOf(typeof(INPUT));
        bool ctrlSent = false;
        try {
            var preRelease = new List<INPUT>(4);
            ushort[] interfereMods = new ushort[] { VK_LMENU, VK_RMENU, VK_LSHIFT, VK_RSHIFT };
            for (int i = 0; i < interfereMods.Length; i++) {
                if ((GetAsyncKeyState(interfereMods[i]) & 0x8000) != 0) {
                    preRelease.Add(MakeKeyInput(interfereMods[i], true));
                }
            }
            if (preRelease.Count > 0) {
                SendInput((uint)preRelease.Count, preRelease.ToArray(), inputSize);
                System.Threading.Thread.Sleep(15);
            }

            INPUT[] downInputs = new INPUT[] {
                MakeKeyInput(VK_LCONTROL, false),
                MakeKeyInput(VK_C, false)
            };
            SendInput((uint)downInputs.Length, downInputs, inputSize);
            ctrlSent = true;
            System.Threading.Thread.Sleep(15);
        } catch (Exception ex) {
            return "{\"ok\":false,\"error\":\"" + JsonEscape(ex.Message) + "\"}";
        } finally {
            if (ctrlSent) {
                try {
                    INPUT[] upInputs = new INPUT[] {
                        MakeKeyInput(VK_C, true),
                        MakeKeyInput(VK_LCONTROL, true)
                    };
                    SendInput((uint)upInputs.Length, upInputs, inputSize);
                } catch {}
            }
        }
        System.Threading.Thread.Sleep(60);
        return "{\"ok\":true}";
    }

    const int RGN_DIFF = 4;
    const uint INPUT_MOUSE = 0;
    const uint MOUSEEVENTF_WHEEL = 0x0800;
    const uint WM_MOUSEWHEEL = 0x020A;
    const uint WM_INPUT = 0x00FF;
    const uint RID_INPUT = 0x10000003;
    const uint RIDEV_INPUTSINK = 0x00000100;
    const uint GA_ROOT = 2;

    static void StartRawWheelWatcher() {
        try {
            var th = new Thread(() => {
                try {
                    byte[] rawBuf = new byte[128];
                    uint hdrSize = (uint)Marshal.SizeOf(typeof(RAWINPUTHEADER));
                    s_rawWndProcKeepAlive = (IntPtr hWnd, uint msg, IntPtr wParam, IntPtr lParam) => {
                        if (msg == WM_INPUT) {
                            try {
                                uint sz = (uint)rawBuf.Length;
                                uint copied = GetRawInputData(lParam, RID_INPUT, rawBuf, ref sz, hdrSize);
                                if (copied >= hdrSize + 8 && copied != unchecked((uint)-1)) {
                                    uint dwType = BitConverter.ToUInt32(rawBuf, 0);
                                    long hDevice = IntPtr.Size == 8 ? BitConverter.ToInt64(rawBuf, 8) : BitConverter.ToInt32(rawBuf, 8);
                                    // Hardware wheel events have non-null hDevice; synthetic SendInput events have hDevice == 0!
                                    if (dwType == 0 && hDevice != 0) {
                                        ushort btnFlags = BitConverter.ToUInt16(rawBuf, (int)hdrSize + 4);
                                        // Strictly observe vertical RI_MOUSE_WHEEL (0x0400) ONLY; ignore horizontal 0x0800!
                                        if ((btnFlags & 0x0400) != 0) {
                                            short wheelDelta = BitConverter.ToInt16(rawBuf, (int)hdrSize + 6);
                                            Interlocked.Increment(ref s_hwWheelSeq);
                                            Interlocked.Exchange(ref s_lastHwWheelDelta, wheelDelta);
                                            Interlocked.Exchange(ref s_lastHwWheelTicks, DateTime.UtcNow.Ticks);
                                        }
                                    }
                                }
                            } catch {}
                        }
                        return DefWindowProcW(hWnd, msg, wParam, lParam);
                    };

                    IntPtr hInst = GetModuleHandleW(null);
                    string clsName = "HcutRawWheelSink_" + System.Diagnostics.Process.GetCurrentProcess().Id;
                    var wc = new WNDCLASSEX {
                        cbSize = (uint)Marshal.SizeOf(typeof(WNDCLASSEX)),
                        lpfnWndProc = s_rawWndProcKeepAlive,
                        hInstance = hInst,
                        lpszClassName = clsName
                    };
                    RegisterClassExW(ref wc);
                    IntPtr hwndMsg = CreateWindowExW(0, clsName, "", 0, 0, 0, 0, 0, new IntPtr(-3), IntPtr.Zero, hInst, IntPtr.Zero);
                    if (hwndMsg == IntPtr.Zero) return;

                    var rid = new RAWINPUTDEVICE[] {
                        new RAWINPUTDEVICE {
                            usUsagePage = 0x01,
                            usUsage = 0x02,
                            dwFlags = RIDEV_INPUTSINK,
                            hwndTarget = hwndMsg
                        }
                    };
                    if (!RegisterRawInputDevices(rid, 1, (uint)Marshal.SizeOf(typeof(RAWINPUTDEVICE)))) return;

                    MSG m;
                    while (GetMessageW(out m, IntPtr.Zero, 0, 0) > 0) {
                        TranslateMessage(ref m);
                        DispatchMessageW(ref m);
                    }
                } catch {}
            });
            th.IsBackground = true;
            th.Name = "HcutRawWheelWatcher";
            th.Start();
        } catch {}
    }

    static long PackRectAtomic(int l, int t, int r, int b) {
        if (r <= l || b <= t) return 0;
        ushort ul = unchecked((ushort)(short)Math.Max(-32768, Math.Min(32767, l)));
        ushort ut = unchecked((ushort)(short)Math.Max(-32768, Math.Min(32767, t)));
        ushort ur = unchecked((ushort)(short)Math.Max(-32768, Math.Min(32767, r)));
        ushort ub = unchecked((ushort)(short)Math.Max(-32768, Math.Min(32767, b)));
        return ((long)ul << 48) | ((long)ut << 32) | ((long)ur << 16) | (long)ub;
    }

    static bool PointInPackedRect(int x, int y, long packed) {
        if (packed == 0) return false;
        int l = (short)((packed >> 48) & 0xFFFF);
        int t = (short)((packed >> 32) & 0xFFFF);
        int r = (short)((packed >> 16) & 0xFFFF);
        int b = (short)(packed & 0xFFFF);
        if (r <= l || b <= t) return false;
        return x >= l && x < r && y >= t && y < b;
    }

    static void RefillGovTokensOnHookThread(long nowTs) {
        long dtTicks = nowTs - s_govLastRefillTs;
        s_govLastRefillTs = nowTs;
        if (dtTicks > 0) {
            double dtSec = (double)dtTicks / (double)Stopwatch.Frequency;
            s_govTokens = Math.Min(GOV_BUCKET_CAP, s_govTokens + dtSec * s_govActiveRate);
        }
    }

    static void UninstallMouseHookOnHookThread() {
        if (s_govWatchdogTimerId != UIntPtr.Zero) {
            try { KillTimer(IntPtr.Zero, s_govWatchdogTimerId); } catch {}
            s_govWatchdogTimerId = UIntPtr.Zero;
        }
        if (s_hMouseHook != IntPtr.Zero) {
            try { UnhookWindowsHookEx(s_hMouseHook); } catch {}
            s_hMouseHook = IntPtr.Zero;
        }
        Interlocked.Exchange(ref s_govHookInstalled, 0);
        Interlocked.Exchange(ref s_govActive, 0);
    }

    // Strict O(1) lock-free WH_MOUSE_LL callback: zero locks, zero allocations, zero Win32 window calls, zero SendInput!
    static IntPtr MouseHookCallback(int nCode, IntPtr wParam, IntPtr lParam) {
        if (nCode < 0 || (uint)wParam.ToInt64() != WM_MOUSEWHEEL) {
            return CallNextHookEx(s_hMouseHook, nCode, wParam, lParam);
        }
        if (Volatile.Read(ref s_govActive) == 0) {
            return CallNextHookEx(s_hMouseHook, nCode, wParam, lParam);
        }

        long nowTs = Stopwatch.GetTimestamp();
        if (nowTs - Interlocked.Read(ref s_govLastHeartbeatTs) > s_govWatchdogTicks) {
            // Watchdog expired: fail-open immediately (timer unhooks cleanly on hook thread)
            Interlocked.Exchange(ref s_govActive, 0);
            return CallNextHookEx(s_hMouseHook, nCode, wParam, lParam);
        }

        MSLLHOOKSTRUCT ms = (MSLLHOOKSTRUCT)Marshal.PtrToStructure(lParam, typeof(MSLLHOOKSTRUCT));
        if ((ms.flags & LLMHF_ANY_INJECTED) != 0) {
            return CallNextHookEx(s_hMouseHook, nCode, wParam, lParam);
        }

        short delta = unchecked((short)((ms.mouseData >> 16) & 0xFFFF));
        if (delta == 0) {
            return CallNextHookEx(s_hMouseHook, nCode, wParam, lParam);
        }

        // Always allow native scrolling over Hcut floating #scroll-panel (e.g. #scroll-thumb-wrap)
        long panelPacked = Interlocked.Read(ref s_govPanelRectPacked);
        if (PointInPackedRect(ms.pt.X, ms.pt.Y, panelPacked)) {
            return CallNextHookEx(s_hMouseHook, nCode, wParam, lParam);
        }

        // Fail-open outside the identified target window rect
        long targetPacked = Interlocked.Read(ref s_govTargetRectPacked);
        if (!PointInPackedRect(ms.pt.X, ms.pt.Y, targetPacked)) {
            return CallNextHookEx(s_hMouseHook, nCode, wParam, lParam);
        }

        RefillGovTokensOnHookThread(nowTs);
        double cost = Math.Abs((double)delta);
        double effectiveCost = Math.Min(cost, GOV_BUCKET_CAP);
        if (s_govTokens + 1e-6 >= effectiveCost) {
            s_govTokens = Math.Max(0.0, s_govTokens - effectiveCost);
            Interlocked.Add(ref s_govPassedDeltaAbs, (long)Math.Abs((int)delta));
            Interlocked.Add(ref s_govPassedDeltaSigned, (long)delta);
            return CallNextHookEx(s_hMouseHook, nCode, wParam, lParam);
        }

        // Over safe speed ceiling -> drop excess raw wheel event cleanly (zero tail scroll, UIPI-safe)
        Interlocked.Add(ref s_govDroppedDeltaAbs, (long)Math.Abs((int)delta));
        Interlocked.Increment(ref s_govDroppedCount);
        Interlocked.Exchange(ref s_govLastDropTs, nowTs);
        return new IntPtr(1);
    }

    static void EnsureWheelGovThreadStarted() {
        if (s_govThreadReady.IsSet && s_govThreadId != 0) return;
        s_mouseHookProcKeepAlive = new LowLevelMouseProc(MouseHookCallback);
        s_govQueueWndProcKeepAlive = (h, m, w, l) => DefWindowProcW(h, m, w, l);
        var th = new Thread(() => {
            try {
                s_govThreadId = GetCurrentThreadId();
                // Creating a hidden message-only window guarantees a Win32 message queue exists before Set()
                IntPtr hInst = GetModuleHandleW(null);
                string cls = "HcutWheelGovQueue_" + Process.GetCurrentProcess().Id;
                var wc = new WNDCLASSEX {
                    cbSize = (uint)Marshal.SizeOf(typeof(WNDCLASSEX)),
                    lpfnWndProc = s_govQueueWndProcKeepAlive,
                    hInstance = hInst,
                    lpszClassName = cls
                };
                RegisterClassExW(ref wc);
                IntPtr qWnd = CreateWindowExW(0, cls, "", 0, 0, 0, 0, 0, new IntPtr(-3), IntPtr.Zero, hInst, IntPtr.Zero);
                s_govThreadReady.Set();

                MSG msg;
                while (GetMessageW(out msg, IntPtr.Zero, 0, 0) > 0) {
                    if (msg.message == WM_APP_GOV_START) {
                        if (s_hMouseHook == IntPtr.Zero) {
                            s_hMouseHook = SetWindowsHookExW(WH_MOUSE_LL, s_mouseHookProcKeepAlive, GetModuleHandleW(null), 0);
                        }
                        bool installed = s_hMouseHook != IntPtr.Zero;
                        Interlocked.Exchange(ref s_govHookInstalled, installed ? 1 : 0);
                        s_govActiveRate = Math.Max(30.0, Math.Min(1080.0, (double)Interlocked.Read(ref s_govRateDeltaPerSec)));
                        s_govTokens = GOV_WHEEL_DELTA;
                        s_govLastRefillTs = Stopwatch.GetTimestamp();
                        if (installed) {
                            Interlocked.Exchange(ref s_govActive, 1);
                            if (s_govWatchdogTimerId == UIntPtr.Zero) {
                                s_govWatchdogTimerId = SetTimer(IntPtr.Zero, UIntPtr.Zero, 250, IntPtr.Zero);
                            }
                        } else {
                            Interlocked.Exchange(ref s_govActive, 0);
                        }
                        s_govSyncDone.Set();
                        continue;
                    }
                    if (msg.message == WM_APP_GOV_STOP) {
                        UninstallMouseHookOnHookThread();
                        s_govSyncDone.Set();
                        continue;
                    }
                    if (msg.message == WM_APP_GOV_RATE) {
                        RefillGovTokensOnHookThread(Stopwatch.GetTimestamp());
                        s_govActiveRate = Math.Max(30.0, Math.Min(1080.0, (double)Interlocked.Read(ref s_govRateDeltaPerSec)));
                        continue;
                    }
                    if (msg.message == WM_TIMER) {
                        if (s_hMouseHook != IntPtr.Zero) {
                            long nowTs = Stopwatch.GetTimestamp();
                            if (Volatile.Read(ref s_govActive) == 0 ||
                                (nowTs - Interlocked.Read(ref s_govLastHeartbeatTs)) > s_govWatchdogTicks) {
                                UninstallMouseHookOnHookThread();
                            }
                        }
                        continue;
                    }
                    TranslateMessage(ref msg);
                    DispatchMessageW(ref msg);
                }
            } catch {
                UninstallMouseHookOnHookThread();
                try { s_govSyncDone.Set(); } catch {}
            }
        });
        th.IsBackground = true;
        th.Name = "HcutWheelGovernor";
        th.Start();
        s_govThreadReady.Wait(1000);
    }

    static bool IsHcutOverlayHwnd(IntPtr hwnd, uint ignorePid) {
        if (hwnd == IntPtr.Zero) return true;
        uint pid;
        GetWindowThreadProcessId(hwnd, out pid);
        if (ignorePid != 0 && pid == ignorePid) return true;
        var sb = new StringBuilder(64);
        GetWindowText(hwnd, sb, 64);
        string t = sb.ToString();
        return t.Contains("Snipper - Hcut");
    }

    static IntPtr FindTargetRootHwndAtPoint(int px, int py, uint ignorePid) {
        IntPtr raw = WindowFromPoint(new POINT { X = px, Y = py });
        if (raw != IntPtr.Zero) {
            IntPtr root = GetAncestor(raw, GA_ROOT);
            if (root == IntPtr.Zero) root = raw;
            if (!IsHcutOverlayHwnd(root, ignorePid)) return root;
        }
        // Fallback: walk top-level Z-order to find topmost visible non-cloaked non-Hcut window containing (px, py)
        IntPtr found = IntPtr.Zero;
        try {
            EnumWindows((hWnd, lp) => {
                if (!IsWindowVisible(hWnd) || IsIconic(hWnd)) return true;
                int cloaked = 0;
                if (DwmGetWindowCloaked(hWnd, DWMWA_CLOAKED, out cloaked, 4) == 0 && cloaked != 0) return true;
                int ex = GetWindowLong(hWnd, GWL_EXSTYLE);
                if ((ex & WS_EX_TRANSPARENT) != 0) return true;
                if (IsHcutOverlayHwnd(hWnd, ignorePid)) return true;
                RECT r;
                if (DwmGetWindowFrame(hWnd, DWMWA_EXTENDED_FRAME_BOUNDS, out r, 16) != 0) {
                    if (!GetWindowRect(hWnd, out r)) return true;
                }
                if (px >= r.Left && px < r.Right && py >= r.Top && py < r.Bottom) {
                    found = hWnd;
                    return false;
                }
                return true;
            }, IntPtr.Zero);
        } catch {}
        return found;
    }

    static void RefreshGovTargetBoundsOffHook() {
        IntPtr h = s_govTargetHwnd;
        if (h == IntPtr.Zero || !IsWindow(h) || !IsWindowVisible(h) || IsIconic(h)) {
            Interlocked.Exchange(ref s_govTargetRectPacked, 0);
            return;
        }
        RECT r;
        if (DwmGetWindowFrame(h, DWMWA_EXTENDED_FRAME_BOUNDS, out r, 16) != 0) {
            if (!GetWindowRect(h, out r)) {
                Interlocked.Exchange(ref s_govTargetRectPacked, 0);
                return;
            }
        }
        Interlocked.Exchange(ref s_govTargetRectPacked, PackRectAtomic(r.Left, r.Top, r.Right, r.Bottom));
    }

    static string StartWheelGovernorJson(int targetX, int targetY, uint ignorePid, int rateDeltaPerSec, int pL, int pT, int pR, int pB) {
        try {
            EnsureWheelGovThreadStarted();
            if (s_govThreadId == 0) {
                return "{\"ok\":false,\"error\":\"governor thread not ready\"}";
            }
            uint scrollLines = 3;
            try { SystemParametersInfoW(SPI_GETWHEELSCROLLLINES, 0, out scrollLines, 0); } catch { scrollLines = 3; }

            IntPtr targetRoot = FindTargetRootHwndAtPoint(targetX, targetY, ignorePid);
            if (targetRoot == IntPtr.Zero) {
                return string.Format(
                    CultureInfo.InvariantCulture,
                    "{{\"ok\":false,\"error\":\"target-hwnd-not-found\",\"scrollLines\":{0}}}",
                    scrollLines
                );
            }

            s_govTargetHwnd = targetRoot;
            RefreshGovTargetBoundsOffHook();
            long targetPacked = Interlocked.Read(ref s_govTargetRectPacked);
            if (targetPacked == 0) {
                return string.Format(
                    CultureInfo.InvariantCulture,
                    "{{\"ok\":false,\"error\":\"target-rect-empty\",\"scrollLines\":{0}}}",
                    scrollLines
                );
            }

            int clampedRate = Math.Max(30, Math.Min(1080, rateDeltaPerSec));
            Interlocked.Exchange(ref s_govRateDeltaPerSec, clampedRate);
            Interlocked.Exchange(ref s_govPanelRectPacked, PackRectAtomic(pL, pT, pR, pB));
            Interlocked.Exchange(ref s_govLastHeartbeatTs, Stopwatch.GetTimestamp());
            Interlocked.Exchange(ref s_govPassedDeltaAbs, 0);
            Interlocked.Exchange(ref s_govPassedDeltaSigned, 0);
            Interlocked.Exchange(ref s_govDroppedDeltaAbs, 0);
            Interlocked.Exchange(ref s_govDroppedCount, 0);
            Interlocked.Exchange(ref s_govLastDropTs, 0);

            s_govSyncDone.Reset();
            PostThreadMessageW(s_govThreadId, WM_APP_GOV_START, IntPtr.Zero, IntPtr.Zero);
            s_govSyncDone.WaitOne(350);

            bool installed = Volatile.Read(ref s_govHookInstalled) == 1;
            int tl = (short)((targetPacked >> 48) & 0xFFFF);
            int tt = (short)((targetPacked >> 32) & 0xFFFF);
            int tr = (short)((targetPacked >> 16) & 0xFFFF);
            int tb = (short)(targetPacked & 0xFFFF);
            return string.Format(
                CultureInfo.InvariantCulture,
                "{{\"ok\":{0},\"hookInstalled\":{0},\"targetHwnd\":{1},\"scrollLines\":{2},\"rateDeltaPerSec\":{3},\"targetRect\":[{4},{5},{6},{7}]}}",
                installed ? "true" : "false", targetRoot.ToInt64(), scrollLines, clampedRate, tl, tt, tr, tb
            );
        } catch (Exception ex) {
            return "{\"ok\":false,\"error\":\"" + JsonEscape(ex.Message) + "\"}";
        }
    }

    static void UpdateWheelGovRateNoReply(int rateDeltaPerSec) {
        int clamped = Math.Max(30, Math.Min(1080, rateDeltaPerSec));
        Interlocked.Exchange(ref s_govRateDeltaPerSec, clamped);
        Interlocked.Exchange(ref s_govLastHeartbeatTs, Stopwatch.GetTimestamp());
        if (s_govThreadId != 0 && Volatile.Read(ref s_govHookInstalled) == 1) {
            PostThreadMessageW(s_govThreadId, WM_APP_GOV_RATE, IntPtr.Zero, IntPtr.Zero);
        }
    }

    static void UpdateWheelGovPanelRectNoReply(int l, int t, int r, int b) {
        Interlocked.Exchange(ref s_govPanelRectPacked, PackRectAtomic(l, t, r, b));
    }

    static void PingWheelGovNoReply() {
        Interlocked.Exchange(ref s_govLastHeartbeatTs, Stopwatch.GetTimestamp());
        if (Volatile.Read(ref s_govActive) == 1) {
            RefreshGovTargetBoundsOffHook();
        }
    }

    static string StopWheelGovernorJson() {
        try {
            Interlocked.Exchange(ref s_govActive, 0);
            Interlocked.Exchange(ref s_govTargetRectPacked, 0);
            Interlocked.Exchange(ref s_govPanelRectPacked, 0);
            s_govTargetHwnd = IntPtr.Zero;
            if (s_govThreadId != 0 && Volatile.Read(ref s_govHookInstalled) == 1) {
                s_govSyncDone.Reset();
                PostThreadMessageW(s_govThreadId, WM_APP_GOV_STOP, IntPtr.Zero, IntPtr.Zero);
                s_govSyncDone.WaitOne(350);
            }
            long passedAbs = Interlocked.Read(ref s_govPassedDeltaAbs);
            long passedSigned = Interlocked.Read(ref s_govPassedDeltaSigned);
            long droppedAbs = Interlocked.Read(ref s_govDroppedDeltaAbs);
            long droppedCnt = Interlocked.Read(ref s_govDroppedCount);
            return string.Format(
                CultureInfo.InvariantCulture,
                "{{\"ok\":true,\"hookInstalled\":{0},\"passedDeltaAbs\":{1},\"passedDeltaSigned\":{2},\"droppedDeltaAbs\":{3},\"droppedCount\":{4}}}",
                Volatile.Read(ref s_govHookInstalled) == 1 ? "true" : "false",
                passedAbs, passedSigned, droppedAbs, droppedCnt
            );
        } catch (Exception ex) {
            return "{\"ok\":false,\"error\":\"" + JsonEscape(ex.Message) + "\"}";
        }
    }

    static MonitorCaptureSlot EnsureRectSlot(string outPath, int w, int h, IntPtr hdcScreen) {
        string fullPath = Path.GetFullPath(outPath);
        MonitorCaptureSlot slot;
        if (s_rectSlots.TryGetValue(fullPath, out slot)) {
            if (slot.W == w && slot.H == h && slot.HdcMem != IntPtr.Zero && slot.HDib != IntPtr.Zero && File.Exists(slot.FilePath)) {
                return slot;
            }
            slot.Dispose();
            s_rectSlots.Remove(fullPath);
        }

        if (s_rectSlots.Count >= 6) {
            foreach (var kv in s_rectSlots) kv.Value.Dispose();
            s_rectSlots.Clear();
        }

        string dir = Path.GetDirectoryName(fullPath);
        if (!string.IsNullOrEmpty(dir)) Directory.CreateDirectory(dir);

        int pixelBytes = w * h * 4;
        int totalBytes = (int)BMP_HEADER_OFFSET + pixelBytes;
        var ns = new MonitorCaptureSlot { Index = -1, W = w, H = h, TotalBytes = totalBytes, FilePath = fullPath };
        try {
            ns.HFile = CreateFileW(fullPath, GENERIC_READ | GENERIC_WRITE, FILE_SHARE_READ | FILE_SHARE_WRITE, IntPtr.Zero, CREATE_ALWAYS, FILE_ATTRIBUTE_TEMPORARY, IntPtr.Zero);
            if (ns.HFile == new IntPtr(-1) || ns.HFile == IntPtr.Zero) { ns.Dispose(); return null; }

            ns.HMap = CreateFileMappingW(ns.HFile, IntPtr.Zero, PAGE_READWRITE, 0, (uint)totalBytes, null);
            if (ns.HMap == IntPtr.Zero) { ns.Dispose(); return null; }

            ns.PView = MapViewOfFile(ns.HMap, FILE_MAP_ALL_ACCESS, 0, 0, (UIntPtr)totalBytes);
            if (ns.PView == IntPtr.Zero) { ns.Dispose(); return null; }

            WriteBmpHeader64(ns.PView, w, h, pixelBytes, totalBytes);

            ns.HdcMem = CreateCompatibleDC(hdcScreen);
            var bmi = new BITMAPINFOHEADER {
                biSize = 40,
                biWidth = w,
                biHeight = -h,
                biPlanes = 1,
                biBitCount = 32,
                biCompression = 0,
                biSizeImage = (uint)pixelBytes
            };

            IntPtr bits;
            ns.HDib = CreateDIBSection(hdcScreen, ref bmi, 0, out bits, ns.HMap, BMP_HEADER_OFFSET);
            if (ns.HDib != IntPtr.Zero && bits != IntPtr.Zero) {
                ns.DirectMappedSection = true;
                ns.PpvBits = bits;
            } else {
                ns.HDib = CreateDIBSection(hdcScreen, ref bmi, 0, out bits, IntPtr.Zero, 0);
                if (ns.HDib == IntPtr.Zero || bits == IntPtr.Zero) { ns.Dispose(); return null; }
                ns.DirectMappedSection = false;
                ns.PpvBits = bits;
            }

            ns.HOld = SelectObject(ns.HdcMem, ns.HDib);
            s_rectSlots[fullPath] = ns;
            return ns;
        } catch {
            ns.Dispose();
            return null;
        }
    }

    // Ultra-low-latency (< 3ms) physical rectangle BitBlt using SRCCOPY ONLY (NO CAPTUREBLT!)
    // so Windows 11 DirectComposition layered/transparent overlays are naturally omitted without hiding windows.
    static string CapturePhysicalRectJson(int x, int y, int w, int h, string outPath) {
        if (w <= 0 || h <= 0 || w > 16384 || h > 16384 || string.IsNullOrEmpty(outPath)) {
            return "{\"ok\":false,\"error\":\"invalid rect or outPath\"}";
        }
        long t0 = DateTime.UtcNow.Ticks;
        IntPtr hdcScreen = GetDC(IntPtr.Zero);
        if (hdcScreen == IntPtr.Zero) return "{\"ok\":false,\"error\":\"GetDC failed\"}";
        try {
            var slot = EnsureRectSlot(outPath, w, h, hdcScreen);
            if (slot == null) return "{\"ok\":false,\"error\":\"EnsureRectSlot failed\"}";

            if (!BitBlt(slot.HdcMem, 0, 0, w, h, hdcScreen, x, y, SRCCOPY)) {
                return "{\"ok\":false,\"error\":\"BitBlt failed\"}";
            }
            GdiFlush();
            int pixelBytes = w * h * 4;
            if (!slot.DirectMappedSection) {
                CopyMemory(new IntPtr(slot.PView.ToInt64() + BMP_HEADER_OFFSET), slot.PpvBits, (UIntPtr)pixelBytes);
            }
            double elapsedMs = (DateTime.UtcNow.Ticks - t0) / 10000.0;
            long wheelSeq = Interlocked.Read(ref s_hwWheelSeq);
            long wheelDelta = Interlocked.Read(ref s_lastHwWheelDelta);
            bool govActive = Volatile.Read(ref s_govActive) == 1 && Volatile.Read(ref s_govHookInstalled) == 1;
            if (govActive) {
                Interlocked.Exchange(ref s_govLastHeartbeatTs, Stopwatch.GetTimestamp());
                RefreshGovTargetBoundsOffHook();
            }
            long govPassedAbs = Interlocked.Read(ref s_govPassedDeltaAbs);
            long govPassedSigned = Interlocked.Read(ref s_govPassedDeltaSigned);
            long govDroppedAbs = Interlocked.Read(ref s_govDroppedDeltaAbs);
            long govDroppedCount = Interlocked.Read(ref s_govDroppedCount);
            long govLastDrop = Interlocked.Read(ref s_govLastDropTs);
            bool govClamping = govActive && govLastDrop > 0 && (Stopwatch.GetTimestamp() - govLastDrop) <= s_govClampHysteresisTicks;
            return string.Format(
                CultureInfo.InvariantCulture,
                "{{\"ok\":true,\"x\":{0},\"y\":{1},\"w\":{2},\"h\":{3},\"path\":\"{4}\",\"headerOffset\":64,\"pixelBytes\":{5},\"totalBytes\":{6},\"directMap\":{7},\"hwWheelSeq\":{8},\"lastHwWheelDelta\":{9},\"govActive\":{10},\"govClamping\":{11},\"govPassedAbs\":{12},\"govPassedSigned\":{13},\"govDroppedAbs\":{14},\"govDroppedCount\":{15},\"elapsedMs\":{16}}}",
                x, y, w, h, JsonEscape(slot.FilePath), pixelBytes, slot.TotalBytes,
                slot.DirectMappedSection ? "true" : "false", wheelSeq, wheelDelta,
                govActive ? "true" : "false", govClamping ? "true" : "false",
                govPassedAbs, govPassedSigned, govDroppedAbs, govDroppedCount,
                elapsedMs.ToString("F2", CultureInfo.InvariantCulture)
            );
        } catch (Exception ex) {
            return "{\"ok\":false,\"error\":\"" + JsonEscape(ex.Message) + "\"}";
        } finally {
            ReleaseDC(IntPtr.Zero, hdcScreen);
        }
    }

    // Punches a click-through & wheel-through hole inside Snipper fullscreen HWND at virtual-desktop physical rect [screenX, screenY, w, h]
    static string ApplyWindowHoleRegionJson(long hwndVal, int screenX, int screenY, int w, int h) {
        IntPtr fullRgn = IntPtr.Zero;
        IntPtr holeRgn = IntPtr.Zero;
        try {
            IntPtr hwnd = new IntPtr(hwndVal);
            RECT winRect;
            if (!GetWindowRect(hwnd, out winRect)) {
                return "{\"ok\":false,\"error\":\"GetWindowRect failed\"}";
            }
            int winW = Math.Max(1, winRect.Right - winRect.Left);
            int winH = Math.Max(1, winRect.Bottom - winRect.Top);

            // Translate virtual-desktop physical screen coordinates -> window-local physical pixel coordinates
            int lx0 = Math.Max(0, Math.Min(winW, screenX - winRect.Left));
            int ly0 = Math.Max(0, Math.Min(winH, screenY - winRect.Top));
            int lx1 = Math.Max(lx0, Math.Min(winW, screenX + w - winRect.Left));
            int ly1 = Math.Max(ly0, Math.Min(winH, screenY + h - winRect.Top));

            fullRgn = CreateRectRgn(0, 0, winW, winH);
            if (fullRgn == IntPtr.Zero) return "{\"ok\":false,\"error\":\"CreateRectRgn full failed\"}";

            if (lx1 > lx0 && ly1 > ly0) {
                holeRgn = CreateRectRgn(lx0, ly0, lx1, ly1);
                if (holeRgn != IntPtr.Zero) {
                    CombineRgn(fullRgn, fullRgn, holeRgn, RGN_DIFF);
                    DeleteObject(holeRgn);
                    holeRgn = IntPtr.Zero;
                }
            }

            int res = SetWindowRgn(hwnd, fullRgn, true);
            if (res == 0) {
                DeleteObject(fullRgn);
                fullRgn = IntPtr.Zero;
                return "{\"ok\":false,\"error\":\"SetWindowRgn failed\"}";
            }
            // Ownership of fullRgn now belongs to Windows; DO NOT DeleteObject(fullRgn)!
            fullRgn = IntPtr.Zero;
            s_holeHwnds.Add(hwndVal);
            return string.Format(
                CultureInfo.InvariantCulture,
                "{{\"ok\":true,\"winX\":{0},\"winY\":{1},\"winW\":{2},\"winH\":{3},\"localX\":{4},\"localY\":{5},\"localW\":{6},\"localH\":{7}}}",
                winRect.Left, winRect.Top, winW, winH, lx0, ly0, lx1 - lx0, ly1 - ly0
            );
        } catch (Exception ex) {
            if (holeRgn != IntPtr.Zero) DeleteObject(holeRgn);
            if (fullRgn != IntPtr.Zero) DeleteObject(fullRgn);
            return "{\"ok\":false,\"error\":\"" + JsonEscape(ex.Message) + "\"}";
        }
    }

    static string ClearWindowRegionJson(long hwndVal) {
        try {
            IntPtr hwnd = new IntPtr(hwndVal);
            SetWindowRgn(hwnd, IntPtr.Zero, true);
            s_holeHwnds.Remove(hwndVal);
            return "{\"ok\":true}";
        } catch (Exception ex) {
            return "{\"ok\":false,\"error\":\"" + JsonEscape(ex.Message) + "\"}";
        }
    }

    static void ClearAllHoleRegionsSafe() {
        foreach (long hv in new List<long>(s_holeHwnds)) {
            try { SetWindowRgn(new IntPtr(hv), IntPtr.Zero, true); } catch {}
        }
        s_holeHwnds.Clear();
    }

    static IntPtr MakeWheelWParam(int delta) {
        int hi = ((short)delta) << 16;
        return new IntPtr(hi);
    }

    static IntPtr MakePointLParam(int px, int py) {
        int packed = (((int)(short)py) << 16) | ((ushort)(short)px);
        return new IntPtr(packed);
    }

    // Safely delivers fine-grained mouse wheel delta (e.g. -48 ~ -60) to virtual-desktop physical point (px, py)
    static string SendWheelAtPhysicalPointJson(int px, int py, int delta) {
        try {
            POINT targetPt = new POINT { X = px, Y = py };
            IntPtr targetHwnd = WindowFromPoint(targetPt);

            POINT curPt;
            bool hasCur = GetCursorPos(out curPt);
            IntPtr curHwnd = hasCur ? WindowFromPoint(curPt) : IntPtr.Zero;

            bool cursorOverSnipperChrome = false;
            if (curHwnd != IntPtr.Zero) {
                IntPtr rootCur = GetAncestor(curHwnd, GA_ROOT);
                if (rootCur == IntPtr.Zero) rootCur = curHwnd;
                var sb = new StringBuilder(64);
                GetWindowText(rootCur, sb, 64);
                string t = sb.ToString();
                if (t.Contains("Snipper - Hcut")) {
                    cursorOverSnipperChrome = true;
                }
            }

            string mode = "sendinput";
            if (cursorOverSnipperChrome && targetHwnd != IntPtr.Zero) {
                // Keep user's cursor steady over Snipper floating controls while posting wheel directly to target window!
                PostMessage(targetHwnd, WM_MOUSEWHEEL, MakeWheelWParam(delta), MakePointLParam(px, py));
                mode = "postmessage";
            } else {
                if (!hasCur) {
                    SetCursorPos(px, py);
                } else if (curHwnd != targetHwnd && targetHwnd != IntPtr.Zero) {
                    IntPtr rootCur = curHwnd != IntPtr.Zero ? GetAncestor(curHwnd, GA_ROOT) : IntPtr.Zero;
                    IntPtr rootTgt = GetAncestor(targetHwnd, GA_ROOT);
                    if (rootCur != rootTgt) {
                        SetCursorPos(px, py);
                    }
                }

                var inputs = new INPUT[1];
                inputs[0].type = INPUT_MOUSE;
                inputs[0].u.mi.dx = 0;
                inputs[0].u.mi.dy = 0;
                inputs[0].u.mi.mouseData = unchecked((uint)delta);
                inputs[0].u.mi.dwFlags = MOUSEEVENTF_WHEEL;
                inputs[0].u.mi.time = 0;
                inputs[0].u.mi.dwExtraInfo = IntPtr.Zero;

                uint sent = SendInput(1, inputs, Marshal.SizeOf(typeof(INPUT)));
                if (sent == 0 && targetHwnd != IntPtr.Zero) {
                    PostMessage(targetHwnd, WM_MOUSEWHEEL, MakeWheelWParam(delta), MakePointLParam(px, py));
                    mode = "postmessage-fallback";
                }
            }

            long wheelSeq = Interlocked.Read(ref s_hwWheelSeq);
            return string.Format(
                CultureInfo.InvariantCulture,
                "{{\"ok\":true,\"mode\":\"{0}\",\"px\":{1},\"py\":{2},\"delta\":{3},\"targetHwnd\":{4},\"hwWheelSeq\":{5}}}",
                mode, px, py, delta, targetHwnd.ToInt64(), wheelSeq
            );
        } catch (Exception ex) {
            return "{\"ok\":false,\"error\":\"" + JsonEscape(ex.Message) + "\"}";
        }
    }

    [STAThread]
    public static void Main(string[] args) {
        EnablePerMonitorDpiV2();
        try {
            Console.InputEncoding = Encoding.UTF8;
            Console.OutputEncoding = Encoding.UTF8;
        } catch {}

        string defaultDir = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "..", "..", "..", "data", "temp_snap");
        try { defaultDir = Path.GetFullPath(defaultDir); } catch {}

        if (args.Length >= 1 && args[0] == "--once") {
            uint ignorePid = args.Length >= 2 ? uint.Parse(args[1]) : 0;
            string dir = args.Length >= 3 && args[2].Length > 0 ? args[2] : defaultDir;
            try {
                Console.WriteLine(CaptureSnapshot(dir, ignorePid, false));
            } catch (Exception ex) {
                Console.WriteLine("{\"ok\":false,\"error\":\"" + JsonEscape(ex.GetType().Name + ": " + ex.Message) + "\"}");
            }
            foreach (var kv in s_slots) kv.Value.Dispose();
            return;
        }

        AppDomain.CurrentDomain.ProcessExit += (s, e) => {
            try { StopWheelGovernorJson(); } catch {}
        };
        StartRawWheelWatcher();

        string line;
        while ((line = Console.ReadLine()) != null) {
            line = line.Trim();
            if (line == "quit") break;
            if (line.StartsWith("fastcap|") || line.StartsWith("capture")) {
                bool fastOnly = line.StartsWith("fastcap|");
                var parts = line.Split('|');
                uint ignorePid = parts.Length >= 2 ? uint.Parse(parts[1]) : 0;
                string dir = parts.Length >= 3 && parts[2].Length > 0 ? parts[2] : defaultDir;
                try {
                    Console.WriteLine(CaptureSnapshot(dir, ignorePid, fastOnly));
                } catch (Exception ex) {
                    Console.WriteLine("{\"ok\":false,\"error\":\"" + JsonEscape(ex.GetType().Name + ": " + ex.Message) + "\"}");
                }
                Console.Out.Flush();
            } else if (line.StartsWith("winchildren|")) {
                var parts = line.Split('|');
                uint ignorePid = parts.Length >= 2 ? uint.Parse(parts[1]) : 0;
                try {
                    Console.WriteLine(BuildFullWindowsWithChildrenJson(ignorePid));
                } catch (Exception ex) {
                    Console.WriteLine("{\"ok\":false,\"error\":\"" + JsonEscape(ex.Message) + "\"}");
                }
                Console.Out.Flush();
            } else if (line.StartsWith("acc|")) {
                var parts = line.Split('|');
                int px = parts.Length >= 2 ? int.Parse(parts[1]) : 0;
                int py = parts.Length >= 3 ? int.Parse(parts[2]) : 0;
                Console.WriteLine(QueryAccessibleAt(px, py));
                Console.Out.Flush();
            } else if (line.StartsWith("notrans|")) {
                var parts = line.Split('|');
                long hwndVal = parts.Length >= 2 ? long.Parse(parts[1]) : 0;
                Console.WriteLine(DisableDwmTransitions(hwndVal));
                Console.Out.Flush();
            } else if (line.StartsWith("rawpopup|")) {
                var parts = line.Split('|');
                long hwndVal = parts.Length >= 2 ? long.Parse(parts[1]) : 0;
                bool noRound = parts.Length >= 3 && parts[2] == "1";
                Console.WriteLine(ApplyZeroAnimPopupStyle(hwndVal, noRound));
                Console.Out.Flush();
            } else if (line.StartsWith("snipshow|")) {
                var parts = line.Split('|');
                long focusHwnd = parts.Length >= 2 ? long.Parse(parts[1]) : 0;
                string spec = parts.Length >= 3 ? parts[2] : "";
                Console.WriteLine(AtomicShowSnippers(focusHwnd, spec));
                Console.Out.Flush();
            } else if (line.StartsWith("snippark_nr|")) {
                var parts = line.Split('|');
                if (parts.Length >= 2) AtomicParkSnippersNoReply(parts[1]);
            } else if (line.StartsWith("retop_nr|")) {
                var parts = line.Split('|');
                if (parts.Length >= 2) ReassertTopmostNoReply(parts[1]);
            } else if (line.StartsWith("nudge_nr|")) {
                var parts = line.Split('|');
                if (parts.Length >= 4) NudgeWindowPhysical(long.Parse(parts[1]), int.Parse(parts[2]), int.Parse(parts[3]));
            } else if (line == "sendcopy") {
                Console.WriteLine(SendCopyShortcutJson());
                Console.Out.Flush();
            } else if (line.StartsWith("dwmflush")) {
                Console.WriteLine(FlushDwmSync());
                Console.Out.Flush();
            } else if (line.StartsWith("wrect|")) {
                var parts = line.Split('|');
                long hwndVal = parts.Length >= 2 ? long.Parse(parts[1]) : 0;
                Console.WriteLine(GetWindowPhysicalRectJson(hwndVal));
                Console.Out.Flush();
            } else if (line.StartsWith("move|")) {
                var parts = line.Split('|');
                long hwndVal = parts.Length >= 2 ? long.Parse(parts[1]) : 0;
                int px = parts.Length >= 3 ? int.Parse(parts[2]) : 0;
                int py = parts.Length >= 4 ? int.Parse(parts[3]) : 0;
                bool ok = MoveWindowNoSize(hwndVal, px, py);
                Console.WriteLine(ok ? "{\"ok\":true}" : "{\"ok\":false}");
                Console.Out.Flush();
            } else if (line.StartsWith("setbounds|")) {
                var parts = line.Split('|');
                if (parts.Length >= 6) {
                    Console.WriteLine(SetWindowPhysicalBounds(long.Parse(parts[1]), int.Parse(parts[2]), int.Parse(parts[3]), int.Parse(parts[4]), int.Parse(parts[5])));
                } else {
                    Console.WriteLine("{\"ok\":false}");
                }
                Console.Out.Flush();
            } else if (line.StartsWith("settop_nr|")) {
                var parts = line.Split('|');
                if (parts.Length >= 6) {
                    SetTopmostBoundsNoReply(long.Parse(parts[1]), int.Parse(parts[2]), int.Parse(parts[3]), int.Parse(parts[4]), int.Parse(parts[5]));
                }
            } else if (line.StartsWith("pinzoom_nr|")) {
                var parts = line.Split('|');
                long pHwnd;
                int pW, pH;
                if (parts.Length >= 5 &&
                    long.TryParse(parts[1], NumberStyles.Integer, CultureInfo.InvariantCulture, out pHwnd) &&
                    int.TryParse(parts[2], NumberStyles.Integer, CultureInfo.InvariantCulture, out pW) &&
                    int.TryParse(parts[3], NumberStyles.Integer, CultureInfo.InvariantCulture, out pH)) {
                    ResizePinAnchoredNoReply(pHwnd, pW, pH, parts[4] == "1");
                }
            } else if (line.StartsWith("dragstart_nr|")) {
                var parts = line.Split('|');
                if (parts.Length >= 2) BeginDragNoReply(long.Parse(parts[1]));
            } else if (line.StartsWith("dragmove_nr|")) {
                var parts = line.Split('|');
                if (parts.Length >= 2) StepDragNoReply(long.Parse(parts[1]));
            } else if (line.StartsWith("dragend_nr|")) {
                var parts = line.Split('|');
                if (parts.Length >= 2) EndDragNoReply(long.Parse(parts[1]));
            } else if (line.StartsWith("rectcap|")) {
                var parts = line.Split(new char[] { '|' }, 6);
                if (parts.Length >= 6) {
                    Console.WriteLine(CapturePhysicalRectJson(int.Parse(parts[1]), int.Parse(parts[2]), int.Parse(parts[3]), int.Parse(parts[4]), parts[5]));
                } else {
                    Console.WriteLine("{\"ok\":false,\"error\":\"rectcap requires 5 args\"}");
                }
                Console.Out.Flush();
            } else if (line.StartsWith("holergn|")) {
                var parts = line.Split('|');
                if (parts.Length >= 6) {
                    Console.WriteLine(ApplyWindowHoleRegionJson(long.Parse(parts[1]), int.Parse(parts[2]), int.Parse(parts[3]), int.Parse(parts[4]), int.Parse(parts[5])));
                } else {
                    Console.WriteLine("{\"ok\":false,\"error\":\"holergn requires 5 args\"}");
                }
                Console.Out.Flush();
            } else if (line.StartsWith("clearrgn|")) {
                var parts = line.Split('|');
                if (parts.Length >= 2) {
                    Console.WriteLine(ClearWindowRegionJson(long.Parse(parts[1])));
                } else {
                    Console.WriteLine("{\"ok\":false,\"error\":\"clearrgn requires hwnd\"}");
                }
                Console.Out.Flush();
            } else if (line.StartsWith("wheel|")) {
                var parts = line.Split('|');
                if (parts.Length >= 4) {
                    Console.WriteLine(SendWheelAtPhysicalPointJson(int.Parse(parts[1]), int.Parse(parts[2]), int.Parse(parts[3])));
                } else {
                    Console.WriteLine("{\"ok\":false,\"error\":\"wheel requires px|py|delta\"}");
                }
                Console.Out.Flush();
            } else if (line == "wheelstate") {
                long seq = Interlocked.Read(ref s_hwWheelSeq);
                long d = Interlocked.Read(ref s_lastHwWheelDelta);
                Console.WriteLine(string.Format(CultureInfo.InvariantCulture, "{{\"ok\":true,\"hwWheelSeq\":{0},\"lastHwWheelDelta\":{1}}}", seq, d));
                Console.Out.Flush();
            } else if (line.StartsWith("wheelgov_start|")) {
                var parts = line.Split('|');
                if (parts.Length >= 9) {
                    Console.WriteLine(StartWheelGovernorJson(
                        int.Parse(parts[1]), int.Parse(parts[2]), uint.Parse(parts[3]), int.Parse(parts[4]),
                        int.Parse(parts[5]), int.Parse(parts[6]), int.Parse(parts[7]), int.Parse(parts[8])
                    ));
                } else {
                    Console.WriteLine("{\"ok\":false,\"error\":\"wheelgov_start requires 8 args\"}");
                }
                Console.Out.Flush();
            } else if (line.StartsWith("wheelgov_rate_nr|")) {
                var parts = line.Split('|');
                if (parts.Length >= 2) UpdateWheelGovRateNoReply(int.Parse(parts[1]));
            } else if (line.StartsWith("wheelgov_panel_nr|")) {
                var parts = line.Split('|');
                if (parts.Length >= 5) UpdateWheelGovPanelRectNoReply(int.Parse(parts[1]), int.Parse(parts[2]), int.Parse(parts[3]), int.Parse(parts[4]));
            } else if (line == "wheelgov_ping_nr") {
                PingWheelGovNoReply();
            } else if (line == "wheelgov_stop") {
                Console.WriteLine(StopWheelGovernorJson());
                Console.Out.Flush();
            }
        }

        StopWheelGovernorJson();

        ClearAllHoleRegionsSafe();
        foreach (var kv in s_slots) kv.Value.Dispose();
        foreach (var kv in s_rectSlots) kv.Value.Dispose();
    }
}
