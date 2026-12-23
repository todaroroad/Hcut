using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.Drawing.Text;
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
    [DllImport("user32.dll")] static extern int GetSystemMetrics(int nIndex);
    [DllImport("user32.dll")] static extern IntPtr LoadCursorW(IntPtr hInstance, IntPtr lpCursorName);
    [DllImport("user32.dll")] static extern IntPtr SetCapture(IntPtr hWnd);
    [DllImport("user32.dll")] static extern bool ReleaseCapture();
    [DllImport("user32.dll")] static extern bool DestroyWindow(IntPtr hWnd);
    [DllImport("user32.dll", SetLastError = true)] static extern bool UpdateLayeredWindow(IntPtr hwnd, IntPtr hdcDst, ref POINT pptDst, ref SIZE psize, IntPtr hdcSrc, ref POINT pptSrc, uint crKey, ref BLENDFUNCTION pblend, uint dwFlags);
    [DllImport("kernel32.dll", EntryPoint = "RtlZeroMemory")] static extern void ZeroMemory(IntPtr dest, UIntPtr size);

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
    [DllImport("msimg32.dll", SetLastError = true)] static extern bool AlphaBlend(IntPtr hdcDest, int xoriginDest, int yoriginDest, int wDest, int hDest, IntPtr hdcSrc, int xoriginSrc, int yoriginSrc, int wSrc, int hSrc, BLENDFUNCTION ftn);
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
    [StructLayout(LayoutKind.Sequential)] public struct SIZE { public int cx, cy; }
    [StructLayout(LayoutKind.Sequential, Pack = 1)]
    struct BLENDFUNCTION {
        public byte BlendOp;
        public byte BlendFlags;
        public byte SourceConstantAlpha;
        public byte AlphaFormat;
    }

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

    // Native Win32 UpdateLayeredWindow (WS_EX_LAYERED) zero-flicker zoom proxy for Paster windows
    const uint ULW_ALPHA = 0x00000002;
    const byte AC_SRC_OVER = 0x00;
    const byte AC_SRC_ALPHA = 0x01;
    const int SM_XVIRTUALSCREEN = 76;
    const int SM_YVIRTUALSCREEN = 77;
    const int SM_CXVIRTUALSCREEN = 78;
    const int SM_CYVIRTUALSCREEN = 79;
    const uint CS_DBLCLKS = 0x0008;
    const uint WS_EX_TOPMOST = 0x00000008;
    const uint WS_EX_LAYERED = 0x00080000;
    const uint WM_MOUSEMOVE = 0x0200;
    const uint WM_LBUTTONDOWN = 0x0201;
    const uint WM_LBUTTONUP = 0x0202;
    const uint WM_LBUTTONDBLCLK = 0x0203;
    const uint WM_RBUTTONDOWN = 0x0204;
    const uint WM_MOUSEHWHEEL = 0x020E;
    const uint WM_MOUSEACTIVATE = 0x0021;
    const uint WM_CAPTURECHANGED = 0x0215;
    const int MA_NOACTIVATE = 3;
    const int MK_SHIFT = 0x0004;
    const int MK_CONTROL = 0x0008;
    const int VK_MENU = 0x12;
    const uint WM_APP_PROXY_CMD = 0x8020;
    const uint WM_APP_PROXY_QUIT = 0x8021;
    static readonly UIntPtr PROXY_TIMER_SETTLE = new UIntPtr(0x4001);
    const uint PROXY_SETTLE_MS = 145;

    sealed class DibSurface : IDisposable {
        public IntPtr Dc = IntPtr.Zero;
        public IntPtr Dib = IntPtr.Zero;
        public IntPtr Old = IntPtr.Zero;
        public IntPtr Bits = IntPtr.Zero;
        public int W = 0;
        public int H = 0;

        public static DibSurface CreateFromImage(Image src, int maxEdge) {
            int sw = Math.Max(1, src.Width);
            int sh = Math.Max(1, src.Height);
            int dw = sw;
            int dh = sh;
            if (maxEdge > 0 && (sw > maxEdge || sh > maxEdge)) {
                double sc = Math.Min((double)maxEdge / sw, (double)maxEdge / sh);
                dw = Math.Max(1, (int)Math.Round(sw * sc));
                dh = Math.Max(1, (int)Math.Round(sh * sc));
            }
            var surf = new DibSurface { W = dw, H = dh };
            IntPtr sdc = GetDC(IntPtr.Zero);
            try {
                surf.Dc = CreateCompatibleDC(sdc);
                BITMAPINFOHEADER bmi = new BITMAPINFOHEADER();
                bmi.biSize = (uint)Marshal.SizeOf(typeof(BITMAPINFOHEADER));
                bmi.biWidth = dw;
                bmi.biHeight = -dh;
                bmi.biPlanes = 1;
                bmi.biBitCount = 32;
                bmi.biCompression = 0;
                surf.Dib = CreateDIBSection(surf.Dc, ref bmi, 0, out surf.Bits, IntPtr.Zero, 0);
                if (surf.Dib == IntPtr.Zero || surf.Bits == IntPtr.Zero) {
                    surf.Dispose();
                    return null;
                }
                surf.Old = SelectObject(surf.Dc, surf.Dib);
                ZeroMemory(surf.Bits, (UIntPtr)((ulong)dw * 4UL * (ulong)dh));
                using (var dstBmp = new Bitmap(dw, dh, dw * 4, PixelFormat.Format32bppPArgb, surf.Bits))
                using (var g = Graphics.FromImage(dstBmp)) {
                    g.CompositingMode = CompositingMode.SourceCopy;
                    g.CompositingQuality = CompositingQuality.HighSpeed;
                    g.InterpolationMode = (dw == sw && dh == sh) ? InterpolationMode.NearestNeighbor : InterpolationMode.HighQualityBilinear;
                    g.PixelOffsetMode = PixelOffsetMode.Half;
                    g.DrawImage(src, new Rectangle(0, 0, dw, dh), new Rectangle(0, 0, sw, sh), GraphicsUnit.Pixel);
                    g.Flush();
                }
                GdiFlush();
                return surf;
            } finally {
                ReleaseDC(IntPtr.Zero, sdc);
            }
        }

        public bool DetectTransparency() {
            if (Bits == IntPtr.Zero || W <= 0 || H <= 0) return false;
            try {
                int stride = W * 4;
                int stepY = Math.Max(1, H / 48);
                int stepX = Math.Max(1, W / 48);
                byte[] row = new byte[stride];
                for (int y = 0; y < H; y += stepY) {
                    Marshal.Copy(IntPtr.Add(Bits, y * stride), row, 0, stride);
                    for (int x = 0; x < W; x += stepX) {
                        if (row[x * 4 + 3] < 252) return true;
                    }
                }
            } catch {}
            return false;
        }

        public void Dispose() {
            if (Old != IntPtr.Zero && Dc != IntPtr.Zero) { SelectObject(Dc, Old); Old = IntPtr.Zero; }
            if (Dib != IntPtr.Zero) { DeleteObject(Dib); Dib = IntPtr.Zero; }
            if (Dc != IntPtr.Zero) { DeleteDC(Dc); Dc = IntPtr.Zero; }
            Bits = IntPtr.Zero;
        }
    }

    sealed class CachedPinBitmap : IDisposable {
        public string FilePath;
        public DibSurface FullDib;
        public DibSurface HalfDib;
        public int OrigW;
        public int OrigH;
        public bool HasAlpha;
        public void Dispose() {
            try { if (FullDib != null) { FullDib.Dispose(); FullDib = null; } } catch {}
            try { if (HalfDib != null) { HalfDib.Dispose(); HalfDib = null; } } catch {}
        }
    }

    sealed class ParkedPinState {
        public long HwndVal;
        public int ParkX;
        public int ParkY;
        public int LastX;
        public int LastY;
        public int LastW;
        public int LastH;
        public long Seq;
    }

    static readonly object s_proxyBmpLock = new object();
    static readonly Dictionary<long, CachedPinBitmap> s_proxyBitmaps = new Dictionary<long, CachedPinBitmap>();
    static readonly ConcurrentQueue<Action> s_proxyActions = new ConcurrentQueue<Action>();
    static readonly Dictionary<long, ParkedPinState> s_parkedPins = new Dictionary<long, ParkedPinState>();
    static readonly object s_proxyInitLock = new object();
    static readonly ManualResetEventSlim s_proxyThreadReady = new ManualResetEventSlim(false);
    static Thread s_proxyThread = null;
    static IntPtr s_proxyHwnd = IntPtr.Zero;
    static WndProcDelegate s_proxyWndProcKeepAlive = null;

    // Reusable 32bpp top-down DIB section for zero-allocation UpdateLayeredWindow commits (proxy UI thread only)
    static IntPtr s_proxyDc = IntPtr.Zero;
    static IntPtr s_proxyDib = IntPtr.Zero;
    static IntPtr s_proxyOldObj = IntPtr.Zero;
    static IntPtr s_proxyBits = IntPtr.Zero;
    static int s_proxyAllocW = 0;
    static int s_proxyAllocH = 0;

    // Active proxy session state (proxy UI thread only)
    static bool s_proxyActive = false;
    static IntPtr s_proxyElectronHwnd = IntPtr.Zero;
    static long s_proxyElectronVal = 0;
    static long s_proxySeq = 0;
    static double s_proxyCx = 0.0;
    static double s_proxyCy = 0.0;
    static double s_proxyBaseW = 280.0;
    static double s_proxyBaseH = 180.0;
    static double s_proxyScale = 1.0;
    static double s_proxyOpacity = 1.0;
    static double s_proxyDpr = 1.0;
    static int s_proxyRot = 0;
    static int s_proxyFlipX = 1;
    static int s_proxyFlipY = 1;
    static int s_proxyExactW = 0;
    static int s_proxyExactH = 0;
    static bool s_proxyIsDark = true;
    static Color s_proxyBorderColor = Color.FromArgb(255, 0, 122, 255);
    static bool s_proxyIsLong = false;
    static double s_proxyScrollRatio = 0.0;
    static bool s_proxyShowOpacityHud = false;
    static int s_proxyLastX = 0;
    static int s_proxyLastY = 0;
    static int s_proxyLastW = 40;
    static int s_proxyLastH = 40;
    static bool s_proxyDragging = false;
    static POINT s_proxyDragCursor0 = new POINT();
    static double s_proxyDragCx0 = 0.0;
    static double s_proxyDragCy0 = 0.0;
    static int s_proxyDragVisX0 = 0;
    static int s_proxyDragVisY0 = 0;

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

    /* =========================================================================
     * Native Win32 UpdateLayeredWindow (WS_EX_LAYERED) Zero-Flicker Zoom Proxy
     * ========================================================================= */
    static Color ParseHexColorOrDefault(string hex, Color fallback) {
        try {
            if (string.IsNullOrEmpty(hex)) return fallback;
            string s = hex.Trim();
            if (s.StartsWith("#")) s = s.Substring(1);
            if (s.Length == 6) {
                int r = int.Parse(s.Substring(0, 2), NumberStyles.HexNumber, CultureInfo.InvariantCulture);
                int g = int.Parse(s.Substring(2, 2), NumberStyles.HexNumber, CultureInfo.InvariantCulture);
                int b = int.Parse(s.Substring(4, 2), NumberStyles.HexNumber, CultureInfo.InvariantCulture);
                return Color.FromArgb(255, r, g, b);
            }
        } catch {}
        return fallback;
    }

    static CachedPinBitmap LoadOrGetProxyBitmap(long hwndVal, string filePath) {
        lock (s_proxyBmpLock) {
            CachedPinBitmap existing;
            if (s_proxyBitmaps.TryGetValue(hwndVal, out existing) &&
                existing != null &&
                existing.FullDib != null &&
                (string.IsNullOrEmpty(filePath) || string.Equals(existing.FilePath, filePath, StringComparison.OrdinalIgnoreCase))) {
                return existing;
            }
        }
        if (string.IsNullOrEmpty(filePath) || !File.Exists(filePath)) return null;
        try {
            byte[] bytes = File.ReadAllBytes(filePath);
            using (var ms = new MemoryStream(bytes))
            using (var img = Image.FromStream(ms, false, false)) {
                var full = DibSurface.CreateFromImage(img, 2560);
                if (full == null) return null;
                DibSurface half = null;
                if (full.W > 1024 || full.H > 1024) {
                    using (var wrap = new Bitmap(full.W, full.H, full.W * 4, PixelFormat.Format32bppPArgb, full.Bits)) {
                        half = DibSurface.CreateFromImage(wrap, 1024);
                    }
                }
                bool hasAlpha = (half ?? full).DetectTransparency();
                var entry = new CachedPinBitmap {
                    FilePath = filePath,
                    FullDib = full,
                    HalfDib = half,
                    OrigW = img.Width,
                    OrigH = img.Height,
                    HasAlpha = hasAlpha
                };
                CachedPinBitmap prev = null;
                lock (s_proxyBmpLock) {
                    s_proxyBitmaps.TryGetValue(hwndVal, out prev);
                    s_proxyBitmaps[hwndVal] = entry;
                }
                if (prev != null) prev.Dispose();
                return entry;
            }
        } catch {
            return null;
        }
    }

    static void PreloadProxyBitmapAsync(long hwndVal, string filePath) {
        if (hwndVal == 0 || string.IsNullOrEmpty(filePath)) return;
        EnsurePinProxyThread();
        ThreadPool.QueueUserWorkItem(_ => {
            try { LoadOrGetProxyBitmap(hwndVal, filePath); } catch {}
        });
    }

    static void EnsurePinProxyThread() {
        if (s_proxyThreadReady.IsSet && s_proxyHwnd != IntPtr.Zero) return;
        lock (s_proxyInitLock) {
            if (s_proxyThread == null) {
                s_proxyThread = new Thread(PinProxyThreadMain);
                s_proxyThread.IsBackground = true;
                s_proxyThread.SetApartmentState(ApartmentState.STA);
                s_proxyThread.Start();
            }
        }
        s_proxyThreadReady.Wait(2000);
    }

    static void PostProxyAction(Action act) {
        EnsurePinProxyThread();
        if (s_proxyHwnd == IntPtr.Zero) return;
        s_proxyActions.Enqueue(act);
        PostMessage(s_proxyHwnd, WM_APP_PROXY_CMD, IntPtr.Zero, IntPtr.Zero);
    }

    static T InvokeProxyFunc<T>(Func<T> fn, T fallback, int timeoutMs = 800) {
        EnsurePinProxyThread();
        if (s_proxyHwnd == IntPtr.Zero) return fallback;
        T result = fallback;
        using (var done = new ManualResetEventSlim(false)) {
            s_proxyActions.Enqueue(() => {
                try { result = fn(); } catch {}
                try { done.Set(); } catch {}
            });
            PostMessage(s_proxyHwnd, WM_APP_PROXY_CMD, IntPtr.Zero, IntPtr.Zero);
            done.Wait(timeoutMs);
        }
        return result;
    }

    static void EnsureProxyDib(int needW, int needH) {
        int w = Math.Max(64, needW);
        int h = Math.Max(64, needH);
        if (s_proxyDib != IntPtr.Zero && s_proxyAllocW >= w && s_proxyAllocH >= h) return;

        int nextW = Math.Max(w, Math.Max(512, (int)(s_proxyAllocW * 1.35)));
        int nextH = Math.Max(h, Math.Max(512, (int)(s_proxyAllocH * 1.35)));
        // Cap growth reasonably to virtual screen max
        int maxVw = Math.Max(1920, GetSystemMetrics(SM_CXVIRTUALSCREEN) + 64);
        int maxVh = Math.Max(1080, GetSystemMetrics(SM_CYVIRTUALSCREEN) + 64);
        if (w <= maxVw) nextW = Math.Min(nextW, maxVw);
        if (h <= maxVh) nextH = Math.Min(nextH, maxVh);

        DisposeProxyDib();

        IntPtr screenDc = GetDC(IntPtr.Zero);
        try {
            s_proxyDc = CreateCompatibleDC(screenDc);
            BITMAPINFOHEADER bmi = new BITMAPINFOHEADER();
            bmi.biSize = (uint)Marshal.SizeOf(typeof(BITMAPINFOHEADER));
            bmi.biWidth = nextW;
            bmi.biHeight = -nextH; // top-down 32bpp BGRA
            bmi.biPlanes = 1;
            bmi.biBitCount = 32;
            bmi.biCompression = 0; // BI_RGB
            s_proxyDib = CreateDIBSection(s_proxyDc, ref bmi, 0, out s_proxyBits, IntPtr.Zero, 0);
            if (s_proxyDib != IntPtr.Zero) {
                s_proxyOldObj = SelectObject(s_proxyDc, s_proxyDib);
                s_proxyAllocW = nextW;
                s_proxyAllocH = nextH;
            }
        } finally {
            ReleaseDC(IntPtr.Zero, screenDc);
        }
    }

    static void DisposeProxyDib() {
        if (s_proxyOldObj != IntPtr.Zero && s_proxyDc != IntPtr.Zero) {
            SelectObject(s_proxyDc, s_proxyOldObj);
            s_proxyOldObj = IntPtr.Zero;
        }
        if (s_proxyDib != IntPtr.Zero) { DeleteObject(s_proxyDib); s_proxyDib = IntPtr.Zero; }
        if (s_proxyDc != IntPtr.Zero) { DeleteDC(s_proxyDc); s_proxyDc = IntPtr.Zero; }
        s_proxyBits = IntPtr.Zero;
        s_proxyAllocW = 0;
        s_proxyAllocH = 0;
    }

    static void ComputeProxyTargetRect(out int nx, out int ny, out int nw, out int nh) {
        bool useExact = Math.Abs(s_proxyScale - 1.0) < 1e-4 && s_proxyRot == 0 && s_proxyExactW > 0 && s_proxyExactH > 0;
        if (useExact) {
            nw = Math.Max(40, s_proxyExactW);
            nh = Math.Max(40, s_proxyExactH);
        } else {
            bool rotSwap = (s_proxyRot % 180) != 0;
            int curDipW = Math.Max(24, (int)Math.Round((rotSwap ? s_proxyBaseH : s_proxyBaseW) * s_proxyScale));
            int curDipH = Math.Max(24, (int)Math.Round((rotSwap ? s_proxyBaseW : s_proxyBaseH) * s_proxyScale));
            int targetDipW = Math.Max(48, curDipW + 24);
            int targetDipH = Math.Max(48, curDipH + 24);
            nw = Math.Max(40, (int)Math.Round(targetDipW * s_proxyDpr));
            nh = Math.Max(40, (int)Math.Round(targetDipH * s_proxyDpr));
        }
        nx = (int)Math.Round(s_proxyCx - nw * 0.5);
        ny = (int)Math.Round(s_proxyCy - nh * 0.5);
    }

    static void FillRoundedRect(Graphics g, Brush brush, Pen pen, float x, float y, float w, float h, float r) {
        float d = Math.Min(r * 2f, Math.Min(w, h));
        if (d < 1f) {
            if (brush != null) g.FillRectangle(brush, x, y, w, h);
            if (pen != null) g.DrawRectangle(pen, x, y, w, h);
            return;
        }
        using (var path = new GraphicsPath()) {
            path.AddArc(x, y, d, d, 180, 90);
            path.AddArc(x + w - d, y, d, d, 270, 90);
            path.AddArc(x + w - d, y + h - d, d, d, 0, 90);
            path.AddArc(x, y + h - d, d, d, 90, 90);
            path.CloseFigure();
            if (brush != null) g.FillPath(brush, path);
            if (pen != null) g.DrawPath(pen, path);
        }
    }

    static bool RenderProxyLayeredFrame(CachedPinBitmap bmpEntry, out int outNx, out int outNy, out int outNw, out int outNh, out int outVisX, out int outVisY) {
        ComputeProxyTargetRect(out outNx, out outNy, out outNw, out outNh);
        s_proxyLastX = outNx;
        s_proxyLastY = outNy;
        s_proxyLastW = outNw;
        s_proxyLastH = outNh;

        int vx = GetSystemMetrics(SM_XVIRTUALSCREEN);
        int vy = GetSystemMetrics(SM_YVIRTUALSCREEN);
        int vw = Math.Max(320, GetSystemMetrics(SM_CXVIRTUALSCREEN));
        int vh = Math.Max(240, GetSystemMetrics(SM_CYVIRTUALSCREEN));

        int visL = Math.Max(vx, outNx);
        int visT = Math.Max(vy, outNy);
        int visR = Math.Min(vx + vw, outNx + outNw);
        int visB = Math.Min(vy + vh, outNy + outNh);
        if (visR <= visL || visB <= visT) {
            visL = Math.Max(vx, Math.Min(vx + vw - 40, outNx));
            visT = Math.Max(vy, Math.Min(vy + vh - 40, outNy));
            visR = visL + 40;
            visB = visT + 40;
        }
        int visW = Math.Max(1, visR - visL);
        int visH = Math.Max(1, visB - visT);
        outVisX = visL;
        outVisY = visT;

        EnsureProxyDib(visW, visH);
        if (s_proxyDib == IntPtr.Zero || s_proxyBits == IntPtr.Zero) return false;

        // Clear top visH rows of top-down DIB to pure transparent (0x00000000)
        ZeroMemory(s_proxyBits, (UIntPtr)((ulong)s_proxyAllocW * 4UL * (ulong)visH));

        int physPad = Math.Max(1, (int)Math.Round(12.0 * s_proxyDpr));
        int ox = outNx - visL;
        int oy = outNy - visT;
        int fx = ox + physPad;
        int fy = oy + physPad;
        int fw = Math.Max(1, outNw - physPad * 2);
        int fh = Math.Max(1, outNh - physPad * 2);

        int clipL = Math.Max(0, fx);
        int clipT = Math.Max(0, fy);
        int clipR = Math.Min(visW, fx + fw);
        int clipB = Math.Min(visH, fy + fh);
        int clipW = Math.Max(0, clipR - clipL);
        int clipH = Math.Max(0, clipB - clipT);

        DibSurface srcDib = bmpEntry.FullDib;
        if (bmpEntry.HalfDib != null && fw <= bmpEntry.HalfDib.W * 1.15 && fh <= bmpEntry.HalfDib.H * 1.15) {
            srcDib = bmpEntry.HalfDib;
        }

        // Fast Pass A: draw outer hollow shadow + optional surface background in GDI+ (only borders / transparent bg)
        bool fastAlphaBlendPath = (srcDib != null && s_proxyRot == 0 && s_proxyFlipX == 1 && s_proxyFlipY == 1);
        double fastDrawX = fx, fastDrawY = fy, fastDrawW = fw, fastDrawH = fh;
        bool needBgFill = bmpEntry.HasAlpha || srcDib == null;
        if (fastAlphaBlendPath && !s_proxyIsLong) {
            double sc = Math.Min((double)fw / Math.Max(1, srcDib.W), (double)fh / Math.Max(1, srcDib.H));
            fastDrawW = Math.Max(1.0, srcDib.W * sc);
            fastDrawH = Math.Max(1.0, srcDib.H * sc);
            fastDrawX = fx + (fw - fastDrawW) * 0.5;
            fastDrawY = fy + (fh - fastDrawH) * 0.5;
            if (Math.Abs(fastDrawW - fw) > 1.5 || Math.Abs(fastDrawH - fh) > 1.5) needBgFill = true;
        } else if (!fastAlphaBlendPath) {
            needBgFill = true;
        }

        using (var surface = new Bitmap(visW, visH, s_proxyAllocW * 4, PixelFormat.Format32bppPArgb, s_proxyBits))
        using (var g = Graphics.FromImage(surface)) {
            g.CompositingQuality = CompositingQuality.HighSpeed;
            g.PixelOffsetMode = PixelOffsetMode.Half;
            g.SmoothingMode = SmoothingMode.None;

            // 1. Hollow outer-ring drop shadow inside physPad (< 0.3ms)
            if (physPad >= 4) {
                g.CompositingMode = CompositingMode.SourceOver;
                float sShift = (float)Math.Round(2.5 * s_proxyDpr);
                int[] alphas = new int[] { 14, 24, 38 };
                float[] offsets = new float[] { physPad * 0.55f, physPad * 0.32f, physPad * 0.14f };
                float[] widths = new float[] { Math.Max(2f, physPad * 0.24f), Math.Max(2f, physPad * 0.22f), Math.Max(1.5f, physPad * 0.18f) };
                for (int i = 0; i < alphas.Length; i++) {
                    float sp = offsets[i];
                    using (var spPen = new Pen(Color.FromArgb(alphas[i], 0, 0, 0), widths[i])) {
                        g.DrawRectangle(spPen, fx - sp * 0.45f, fy + sShift * (1.0f - i * 0.22f) - sp * 0.2f, fw + sp * 0.9f, fh + sp * 0.75f);
                    }
                }
            }

            if (clipW > 0 && clipH > 0 && needBgFill) {
                g.CompositingMode = CompositingMode.SourceCopy;
                using (var bgBrush = new SolidBrush(s_proxyIsDark ? Color.FromArgb(255, 44, 44, 46) : Color.White)) {
                    g.FillRectangle(bgBrush, clipL, clipT, clipW, clipH);
                }
            }

            // Fallback path for rotated/flipped images (fast NearestNeighbor during active wheel burst; Electron restores HQ on settle)
            if (!fastAlphaBlendPath && srcDib != null && clipW > 0 && clipH > 0) {
                g.SetClip(new Rectangle(clipL, clipT, clipW, clipH));
                g.CompositingMode = bmpEntry.HasAlpha ? CompositingMode.SourceOver : CompositingMode.SourceCopy;
                g.InterpolationMode = InterpolationMode.NearestNeighbor;
                bool rotSwap = (s_proxyRot % 180) != 0;
                double unrotW = Math.Max(1.0, rotSwap ? fh : fw);
                double unrotH = Math.Max(1.0, rotSwap ? fw : fh);
                double sc = Math.Min(unrotW / Math.Max(1, srcDib.W), unrotH / Math.Max(1, srcDib.H));
                float drawW = (float)Math.Max(1.0, srcDib.W * sc);
                float drawH = (float)Math.Max(1.0, srcDib.H * sc);
                using (var srcWrap = new Bitmap(srcDib.W, srcDib.H, srcDib.W * 4, PixelFormat.Format32bppPArgb, srcDib.Bits)) {
                    var state = g.Save();
                    g.TranslateTransform(fx + fw * 0.5f, fy + fh * 0.5f);
                    if (s_proxyRot != 0) g.RotateTransform(s_proxyRot);
                    if (s_proxyFlipX != 1 || s_proxyFlipY != 1) g.ScaleTransform(s_proxyFlipX, s_proxyFlipY);
                    g.DrawImage(srcWrap, new RectangleF(-drawW * 0.5f, -drawH * 0.5f, drawW, drawH), new RectangleF(0, 0, srcDib.W, srcDib.H), GraphicsUnit.Pixel);
                    g.Restore(state);
                }
                g.ResetClip();
            }
            g.Flush();
        }
        GdiFlush();

        // Fast Pass B: msimg32.dll native AlphaBlend (DIB -> DIB, ~3-7ms even at 2000x1400!)
        if (fastAlphaBlendPath && clipW > 0 && clipH > 0) {
            double dX = fastDrawX;
            double dY = fastDrawY;
            double dW = fastDrawW;
            double dH = fastDrawH;
            if (s_proxyIsLong) {
                dW = fw;
                dH = Math.Max((double)fh, ((double)srcDib.H / Math.Max(1, srcDib.W)) * fw);
                dX = fx;
                dY = fy - s_proxyScrollRatio * dH;
            }
            int dL = Math.Max(clipL, (int)Math.Floor(dX));
            int dT = Math.Max(clipT, (int)Math.Floor(dY));
            int dR = Math.Min(clipR, (int)Math.Ceiling(dX + dW));
            int dB = Math.Min(clipB, (int)Math.Ceiling(dY + dH));
            int blitW = dR - dL;
            int blitH = dB - dT;
            if (blitW > 0 && blitH > 0) {
                int sL = Math.Max(0, Math.Min(srcDib.W - 1, (int)Math.Floor(((dL - dX) / Math.Max(1.0, dW)) * srcDib.W)));
                int sT = Math.Max(0, Math.Min(srcDib.H - 1, (int)Math.Floor(((dT - dY) / Math.Max(1.0, dH)) * srcDib.H)));
                int sR = Math.Max(sL + 1, Math.Min(srcDib.W, (int)Math.Ceiling(((dR - dX) / Math.Max(1.0, dW)) * srcDib.W)));
                int sB = Math.Max(sT + 1, Math.Min(srcDib.H, (int)Math.Ceiling(((dB - dY) / Math.Max(1.0, dH)) * srcDib.H)));
                BLENDFUNCTION imgBf = new BLENDFUNCTION {
                    BlendOp = AC_SRC_OVER,
                    BlendFlags = 0,
                    SourceConstantAlpha = 255,
                    AlphaFormat = AC_SRC_ALPHA
                };
                AlphaBlend(s_proxyDc, dL, dT, blitW, blitH, srcDib.Dc, sL, sT, sR - sL, sB - sT, imgBf);
                GdiFlush();
            }
        }

        // Fast Pass C: tiny HUD pill + crisp 1px border outline (< 0.5ms)
        using (var surface = new Bitmap(visW, visH, s_proxyAllocW * 4, PixelFormat.Format32bppPArgb, s_proxyBits))
        using (var g = Graphics.FromImage(surface)) {
            g.CompositingQuality = CompositingQuality.HighSpeed;
            g.PixelOffsetMode = PixelOffsetMode.Half;

            if (clipW > 0 && clipH > 0 && fw >= (int)(70 * s_proxyDpr) && fh >= (int)(40 * s_proxyDpr)) {
                g.SetClip(new Rectangle(clipL, clipT, clipW, clipH));
                g.CompositingMode = CompositingMode.SourceOver;
                string hudText = s_proxyShowOpacityHud
                    ? string.Format(CultureInfo.InvariantCulture, "透明度 {0}%", (int)Math.Round(s_proxyOpacity * 100.0))
                    : string.Format(CultureInfo.InvariantCulture, "{0}%", (int)Math.Round(s_proxyScale * 100.0));
                float fontPx = Math.Max(10f, (float)(11.0 * s_proxyDpr));
                g.SmoothingMode = SmoothingMode.AntiAlias;
                g.TextRenderingHint = TextRenderingHint.AntiAliasGridFit;
                using (var font = new Font("Segoe UI", fontPx, FontStyle.Regular, GraphicsUnit.Pixel)) {
                    SizeF ts = g.MeasureString(hudText, font);
                    float padX = (float)(9.0 * s_proxyDpr);
                    float padY = (float)(3.5 * s_proxyDpr);
                    float pillW = Math.Min(fw - (float)(16 * s_proxyDpr), ts.Width + padX * 1.4f);
                    float pillH = ts.Height + padY * 1.5f;
                    float px = fx + (float)(8.0 * s_proxyDpr);
                    float py = fy + fh - pillH - (float)(8.0 * s_proxyDpr);
                    if (px + pillW > 0 && px < visW && py + pillH > 0 && py < visH) {
                        Color pillBg = s_proxyIsDark ? Color.FromArgb(232, 44, 44, 46) : Color.FromArgb(235, 252, 252, 254);
                        Color pillBd = s_proxyIsDark ? Color.FromArgb(46, 255, 255, 255) : Color.FromArgb(30, 0, 0, 0);
                        Color pillFg = s_proxyIsDark ? Color.FromArgb(255, 245, 245, 247) : Color.FromArgb(255, 29, 29, 31);
                        using (var pb = new SolidBrush(pillBg))
                        using (var pp = new Pen(pillBd, Math.Max(1f, (float)(0.75 * s_proxyDpr))))
                        using (var tb = new SolidBrush(pillFg)) {
                            FillRoundedRect(g, pb, pp, px, py, pillW, pillH, pillH * 0.5f);
                            g.DrawString(hudText, font, tb, px + (pillW - ts.Width) * 0.5f, py + (pillH - ts.Height) * 0.5f);
                        }
                    }
                }
                g.ResetClip();
            }

            g.CompositingMode = CompositingMode.SourceCopy;
            float bw = Math.Max(1f, (float)Math.Round(s_proxyDpr));
            g.SmoothingMode = SmoothingMode.None;
            using (var borderPen = new Pen(s_proxyBorderColor, bw)) {
                float half = bw * 0.5f;
                g.DrawRectangle(borderPen, fx - half, fy - half, fw + bw, fh + bw);
            }
            g.Flush();
        }
        GdiFlush();

        IntPtr hdcScreen = GetDC(IntPtr.Zero);
        try {
            POINT ptDst = new POINT { X = visL, Y = visT };
            SIZE sz = new SIZE { cx = visW, cy = visH };
            POINT ptSrc = new POINT { X = 0, Y = 0 };
            byte alpha = (byte)Math.Max(38, Math.Min(255, (int)Math.Round(s_proxyOpacity * 255.0)));
            BLENDFUNCTION bf = new BLENDFUNCTION {
                BlendOp = AC_SRC_OVER,
                BlendFlags = 0,
                SourceConstantAlpha = alpha,
                AlphaFormat = AC_SRC_ALPHA
            };
            return UpdateLayeredWindow(s_proxyHwnd, hdcScreen, ref ptDst, ref sz, s_proxyDc, ref ptSrc, 0, ref bf, ULW_ALPHA);
        } finally {
            ReleaseDC(IntPtr.Zero, hdcScreen);
        }
    }

    static void EmitProxySettle(string action) {
        if (!s_proxyActive || s_proxyElectronVal == 0) return;
        KillTimer(s_proxyHwnd, PROXY_TIMER_SETTLE);
        ParkedPinState st;
        if (s_parkedPins.TryGetValue(s_proxyElectronVal, out st)) {
            st.LastX = s_proxyLastX;
            st.LastY = s_proxyLastY;
            st.LastW = s_proxyLastW;
            st.LastH = s_proxyLastH;
            st.Seq = s_proxySeq;
        }
        Console.WriteLine(string.Format(
            CultureInfo.InvariantCulture,
            "EVT|pinzoom_settle|{0}|{1}|{2:0.######}|{3:0.####}|{4}|{5}|{6}|{7}|{8}",
            s_proxyElectronVal, s_proxySeq, s_proxyScale, s_proxyOpacity,
            s_proxyLastX, s_proxyLastY, s_proxyLastW, s_proxyLastH, action ?? "settle"
        ));
        Console.Out.Flush();
    }

    static void ApplyProxyStepAndRender(int dir, bool isCtrlOpacity) {
        CachedPinBitmap bmp = null;
        lock (s_proxyBmpLock) { s_proxyBitmaps.TryGetValue(s_proxyElectronVal, out bmp); }
        if (bmp == null || bmp.FullDib == null) {
            EmitProxySettle("settle");
            return;
        }
        if (isCtrlOpacity) {
            double nextOp = Math.Min(1.0, Math.Max(0.15, s_proxyOpacity + dir * 0.06));
            s_proxyOpacity = nextOp;
            s_proxyShowOpacityHud = true;
        } else {
            double factor = dir > 0 ? 1.1 : (1.0 / 1.1);
            double rawNext = Math.Min(8.0, Math.Max(0.15, s_proxyScale * factor));
            double snapped = Math.Abs(rawNext - 1.0) < 1e-4 ? 1.0 : rawNext;
            if (Math.Abs(snapped - s_proxyScale) < 1e-9 && s_proxyActive) {
                SetTimer(s_proxyHwnd, PROXY_TIMER_SETTLE, PROXY_SETTLE_MS, IntPtr.Zero);
                return;
            }
            s_proxyScale = snapped;
            s_proxyShowOpacityHud = false;
        }
        s_proxySeq++;
        int nx, ny, nw, nh, vx, vy;
        RenderProxyLayeredFrame(bmp, out nx, out ny, out nw, out nh, out vx, out vy);
        SetTimer(s_proxyHwnd, PROXY_TIMER_SETTLE, PROXY_SETTLE_MS, IntPtr.Zero);
    }

    static IntPtr PinProxyWndProc(IntPtr hWnd, uint msg, IntPtr wParam, IntPtr lParam) {
        if (msg == WM_APP_PROXY_CMD) {
            Action act;
            while (s_proxyActions.TryDequeue(out act)) {
                try { act(); } catch {}
            }
            return IntPtr.Zero;
        }
        if (msg == WM_APP_PROXY_QUIT) {
            KillTimer(hWnd, PROXY_TIMER_SETTLE);
            ShowWindow(hWnd, SW_HIDE);
            DisposeProxyDib();
            DestroyWindow(hWnd);
            return IntPtr.Zero;
        }
        if (msg == WM_MOUSEACTIVATE) {
            return (IntPtr)MA_NOACTIVATE;
        }
        if (msg == WM_TIMER && wParam == (IntPtr)(long)PROXY_TIMER_SETTLE.ToUInt64()) {
            if (!s_proxyDragging) {
                EmitProxySettle("settle");
            }
            return IntPtr.Zero;
        }
        if ((msg == WM_MOUSEWHEEL || msg == WM_MOUSEHWHEEL) && s_proxyActive) {
            short wheelDelta = (short)((wParam.ToInt64() >> 16) & 0xFFFF);
            int keyFlags = (int)(wParam.ToInt64() & 0xFFFF);
            bool ctrl = (keyFlags & MK_CONTROL) != 0;
            bool shift = (keyFlags & MK_SHIFT) != 0;
            bool alt = (GetAsyncKeyState(VK_MENU) & 0x8000) != 0;
            if (msg == WM_MOUSEHWHEEL && !shift) return IntPtr.Zero;
            if (wheelDelta == 0) return IntPtr.Zero;
            int dir = msg == WM_MOUSEHWHEEL ? (wheelDelta < 0 ? 1 : -1) : (wheelDelta > 0 ? 1 : -1);
            if (!ctrl && s_proxyIsLong && !shift && !alt) {
                EmitProxySettle("settle");
                return IntPtr.Zero;
            }
            ApplyProxyStepAndRender(dir, ctrl);
            return IntPtr.Zero;
        }
        if (msg == WM_LBUTTONDOWN && s_proxyActive) {
            KillTimer(hWnd, PROXY_TIMER_SETTLE);
            POINT cur;
            RECT pr;
            if (GetCursorPos(out cur) && GetWindowRect(hWnd, out pr)) {
                s_proxyDragging = true;
                s_proxyDragCursor0 = cur;
                s_proxyDragCx0 = s_proxyCx;
                s_proxyDragCy0 = s_proxyCy;
                s_proxyDragVisX0 = pr.Left;
                s_proxyDragVisY0 = pr.Top;
                SetCapture(hWnd);
            }
            return IntPtr.Zero;
        }
        if (msg == WM_MOUSEMOVE && s_proxyActive && s_proxyDragging) {
            POINT cur;
            if (GetCursorPos(out cur)) {
                int dx = cur.X - s_proxyDragCursor0.X;
                int dy = cur.Y - s_proxyDragCursor0.Y;
                s_proxyCx = s_proxyDragCx0 + dx;
                s_proxyCy = s_proxyDragCy0 + dy;
                s_proxyLastX = (int)Math.Round(s_proxyCx - s_proxyLastW * 0.5);
                s_proxyLastY = (int)Math.Round(s_proxyCy - s_proxyLastH * 0.5);
                SetWindowPos(hWnd, IntPtr.Zero, s_proxyDragVisX0 + dx, s_proxyDragVisY0 + dy, 0, 0, SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE);
            }
            return IntPtr.Zero;
        }
        if ((msg == WM_LBUTTONUP || msg == WM_CAPTURECHANGED) && s_proxyDragging) {
            s_proxyDragging = false;
            try { ReleaseCapture(); } catch {}
            s_proxySeq++;
            EmitProxySettle("settle");
            return IntPtr.Zero;
        }
        if (msg == WM_RBUTTONDOWN && s_proxyActive) {
            EmitProxySettle("rclick");
            return IntPtr.Zero;
        }
        if (msg == WM_LBUTTONDBLCLK && s_proxyActive) {
            EmitProxySettle("dblclick");
            return IntPtr.Zero;
        }
        return DefWindowProcW(hWnd, msg, wParam, lParam);
    }

    static void PinProxyThreadMain() {
        try {
            s_proxyWndProcKeepAlive = new WndProcDelegate(PinProxyWndProc);
            IntPtr hInst = GetModuleHandleW(null);
            WNDCLASSEX wc = new WNDCLASSEX();
            wc.cbSize = (uint)Marshal.SizeOf(typeof(WNDCLASSEX));
            wc.style = CS_DBLCLKS;
            wc.lpfnWndProc = s_proxyWndProcKeepAlive;
            wc.hInstance = hInst;
            wc.hCursor = LoadCursorW(IntPtr.Zero, new IntPtr(32512)); // IDC_ARROW
            wc.lpszClassName = "HcutPinZoomProxy";
            RegisterClassExW(ref wc);

            s_proxyHwnd = CreateWindowExW(
                WS_EX_LAYERED | WS_EX_TOPMOST | WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE,
                "HcutPinZoomProxy",
                "",
                unchecked((uint)WS_POPUP),
                0, 0, 1, 1,
                IntPtr.Zero, IntPtr.Zero, hInst, IntPtr.Zero
            );
            if (s_proxyHwnd != IntPtr.Zero) {
                int disable = 1;
                DwmSetIntAttribute(s_proxyHwnd, DWMWA_TRANSITIONS_FORCEDISABLED, ref disable, 4);
            }
        } catch {}
        s_proxyThreadReady.Set();
        if (s_proxyHwnd == IntPtr.Zero) return;

        MSG m;
        while (GetMessageW(out m, IntPtr.Zero, 0, 0) > 0) {
            TranslateMessage(ref m);
            DispatchMessageW(ref m);
        }
    }

    static void HandleProxyWheelCommand(
        long hwndVal, string filePath, int dir, double baseW, double baseH, double curScale,
        int rot, int flipX, int flipY, double opacity, double dpr, string borderHex, bool isDark,
        int exactW, int exactH, bool isLong, double scrollRatio
    ) {
        PostProxyAction(() => {
            if (hwndVal == 0 || dir == 0) return;
            IntPtr eHwnd = new IntPtr(hwndVal);
            if (!IsWindow(eHwnd)) return;

            CachedPinBitmap bmp = LoadOrGetProxyBitmap(hwndVal, filePath);
            if (bmp == null || bmp.FullDib == null) {
                Console.WriteLine(string.Format(CultureInfo.InvariantCulture, "EVT|pinzoom_fallback|{0}|{1}", hwndVal, dir));
                Console.Out.Flush();
                return;
            }

            if (s_proxyActive && s_proxyElectronVal == hwndVal) {
                // Already active for this pin: accumulate step smoothly on authoritative C# scale
                ApplyProxyStepAndRender(dir, false);
                return;
            }

            // If another pin was active in proxy, flush its settle immediately before switching
            if (s_proxyActive && s_proxyElectronVal != hwndVal) {
                EmitProxySettle("settle");
                ShowWindow(s_proxyHwnd, SW_HIDE);
                s_proxyActive = false;
                s_proxyElectronHwnd = IntPtr.Zero;
                s_proxyElectronVal = 0;
            }

            RECT er;
            if (!GetWindowRect(eHwnd, out er)) return;

            // Compute next scale from Electron's pre-wheel curScale + 1 wheel step
            double factor = dir > 0 ? 1.1 : (1.0 / 1.1);
            double rawNext = Math.Min(8.0, Math.Max(0.15, curScale * factor));
            double nextScale = Math.Abs(rawNext - 1.0) < 1e-4 ? 1.0 : rawNext;

            s_proxyElectronHwnd = eHwnd;
            s_proxyElectronVal = hwndVal;
            s_proxyCx = (er.Left + er.Right) * 0.5;
            s_proxyCy = (er.Top + er.Bottom) * 0.5;
            s_proxyBaseW = Math.Max(24.0, baseW);
            s_proxyBaseH = Math.Max(24.0, baseH);
            s_proxyScale = nextScale;
            s_proxyOpacity = Math.Min(1.0, Math.Max(0.15, opacity));
            s_proxyDpr = dpr > 0.1 ? dpr : 1.0;
            s_proxyRot = ((rot % 360) + 360) % 360;
            s_proxyFlipX = flipX < 0 ? -1 : 1;
            s_proxyFlipY = flipY < 0 ? -1 : 1;
            s_proxyExactW = exactW > 0 ? exactW : 0;
            s_proxyExactH = exactH > 0 ? exactH : 0;
            s_proxyIsDark = isDark;
            s_proxyBorderColor = ParseHexColorOrDefault(borderHex, Color.FromArgb(255, 0, 122, 255));
            s_proxyIsLong = isLong;
            s_proxyScrollRatio = Math.Max(0.0, Math.Min(1.0, scrollRatio));
            s_proxyShowOpacityHud = false;
            s_proxyDragging = false;
            s_proxySeq++;

            int nx, ny, nw, nh, vx, vy;
            if (!RenderProxyLayeredFrame(bmp, out nx, out ny, out nw, out nh, out vx, out vy)) {
                Console.WriteLine(string.Format(CultureInfo.InvariantCulture, "EVT|pinzoom_fallback|{0}|{1}", hwndVal, dir));
                Console.Out.Flush();
                return;
            }

            int parkX = er.Left;
            int parkY = GetSystemMetrics(SM_YVIRTUALSCREEN) + GetSystemMetrics(SM_CYVIRTUALSCREEN) + 4000;
            s_parkedPins[hwndVal] = new ParkedPinState {
                HwndVal = hwndVal,
                ParkX = parkX,
                ParkY = parkY,
                LastX = nx,
                LastY = ny,
                LastW = nw,
                LastH = nh,
                Seq = s_proxySeq
            };

            // Align right after VSync so Show(Proxy) + Park(Electron) commit in the EXACT same single DWM frame!
            try { DwmFlush(); } catch {}
            SetWindowPos(s_proxyHwnd, HWND_TOPMOST, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_SHOWWINDOW);
            SetWindowPos(eHwnd, IntPtr.Zero, parkX, parkY, 0, 0, SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE);
            s_proxyActive = true;
            SetTimer(s_proxyHwnd, PROXY_TIMER_SETTLE, PROXY_SETTLE_MS, IntPtr.Zero);
        });
    }

    static string HandleProxyPrepCommand(long hwndVal, long seq, int finalW, int finalH) {
        return InvokeProxyFunc(() => {
            if (s_proxyActive && s_proxyElectronVal == hwndVal && s_proxySeq != seq) {
                return "{\"ok\":false,\"stale\":true}";
            }
            ParkedPinState st;
            if (!s_parkedPins.TryGetValue(hwndVal, out st) || st.Seq != seq) {
                return "{\"ok\":false,\"stale\":true}";
            }
            IntPtr eHwnd = new IntPtr(hwndVal);
            if (!IsWindow(eHwnd)) {
                s_parkedPins.Remove(hwndVal);
                return "{\"ok\":false,\"destroyed\":true}";
            }
            int w = Math.Max(40, finalW);
            int h = Math.Max(40, finalH);
            st.LastW = w;
            st.LastH = h;
            InvalidatePinZoomAnchor(eHwnd);
            SetWindowPos(eHwnd, IntPtr.Zero, st.ParkX, st.ParkY, w, h, SWP_NOZORDER | SWP_NOACTIVATE);
            return "{\"ok\":true}";
        }, "{\"ok\":false,\"timeout\":true}");
    }

    static void HandleProxyCommitCommand(long hwndVal, long seq, int finalX, int finalY) {
        PostProxyAction(() => {
            if (s_proxyActive && s_proxyElectronVal == hwndVal && s_proxySeq != seq) return;
            ParkedPinState st;
            if (!s_parkedPins.TryGetValue(hwndVal, out st) || st.Seq != seq) return;
            IntPtr eHwnd = new IntPtr(hwndVal);
            bool hideProxy = s_proxyActive && s_proxyElectronVal == hwndVal;
            if (IsWindow(eHwnd)) {
                try { DwmFlush(); } catch {}
                SetWindowPos(eHwnd, HWND_TOPMOST, finalX, finalY, 0, 0, SWP_NOSIZE | SWP_NOACTIVATE);
            }
            if (hideProxy) {
                KillTimer(s_proxyHwnd, PROXY_TIMER_SETTLE);
                ShowWindow(s_proxyHwnd, SW_HIDE);
                s_proxyActive = false;
                s_proxyElectronHwnd = IntPtr.Zero;
                s_proxyElectronVal = 0;
            }
            s_parkedPins.Remove(hwndVal);
        });
    }

    static string HandleProxyCancelCommand(long hwndVal, bool restoreOnScreen, bool disposeBmp) {
        if (disposeBmp) {
            CachedPinBitmap old = null;
            lock (s_proxyBmpLock) {
                if (s_proxyBitmaps.TryGetValue(hwndVal, out old)) {
                    s_proxyBitmaps.Remove(hwndVal);
                }
            }
            if (old != null) old.Dispose();
        }
        if (!s_proxyThreadReady.IsSet || s_proxyHwnd == IntPtr.Zero) return "{\"ok\":true}";
        return InvokeProxyFunc(() => {
            if (s_proxyActive && s_proxyElectronVal == hwndVal) {
                KillTimer(s_proxyHwnd, PROXY_TIMER_SETTLE);
                ShowWindow(s_proxyHwnd, SW_HIDE);
                s_proxyActive = false;
                s_proxyDragging = false;
                s_proxyElectronHwnd = IntPtr.Zero;
                s_proxyElectronVal = 0;
            }
            ParkedPinState st;
            if (s_parkedPins.TryGetValue(hwndVal, out st)) {
                IntPtr eHwnd = new IntPtr(hwndVal);
                if (restoreOnScreen && IsWindow(eHwnd)) {
                    SetWindowPos(eHwnd, HWND_TOPMOST, st.LastX, st.LastY, st.LastW, st.LastH, SWP_NOACTIVATE);
                }
                s_parkedPins.Remove(hwndVal);
            }
            return "{\"ok\":true}";
        }, "{\"ok\":true}");
    }

    static void ShutdownPinProxy() {
        try {
            if (s_proxyHwnd != IntPtr.Zero) {
                PostMessage(s_proxyHwnd, WM_APP_PROXY_QUIT, IntPtr.Zero, IntPtr.Zero);
            }
        } catch {}
        lock (s_proxyBmpLock) {
            foreach (var kv in s_proxyBitmaps) {
                try { if (kv.Value != null) kv.Value.Dispose(); } catch {}
            }
            s_proxyBitmaps.Clear();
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
            Console.SetOut(TextWriter.Synchronized(Console.Out));
        } catch {}

        string defaultDir = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "..", "..", "..", "data", "temp_snap");
        try { defaultDir = Path.GetFullPath(defaultDir); } catch {}

        if (args.Length >= 2 && args[0] == "--bench-proxy") {
            EnsurePinProxyThread();
            string resJson = InvokeProxyFunc(() => {
                var swLoad = Stopwatch.StartNew();
                var bmp = LoadOrGetProxyBitmap(999999, args[1]);
                swLoad.Stop();
                if (bmp == null) return "{\"ok\":false,\"error\":\"load failed\"}";
                s_proxyCx = 960.5;
                s_proxyCy = 540.5;
                s_proxyBaseW = 514.0;
                s_proxyBaseH = 768.0;
                s_proxyScale = 1.0;
                s_proxyOpacity = 1.0;
                s_proxyDpr = 1.5;
                s_proxyRot = 0;
                s_proxyFlipX = 1;
                s_proxyFlipY = 1;
                s_proxyIsDark = true;
                s_proxyBorderColor = ParseHexColorOrDefault("#209cee", Color.Blue);
                s_proxyIsLong = false;
                double maxDrift = 0.0;
                int okFrames = 0;
                int totalSteps = 20;
                double sumMs = 0.0;
                double maxMs = 0.0;
                for (int i = 0; i < totalSteps; i++) {
                    double factor = (i < 10) ? 1.1 : (1.0 / 1.1);
                    s_proxyScale = Math.Min(8.0, Math.Max(0.15, s_proxyScale * factor));
                    if (Math.Abs(s_proxyScale - 1.0) < 1e-4) s_proxyScale = 1.0;
                    var sw = Stopwatch.StartNew();
                    int nx, ny, nw, nh, vx, vy;
                    bool ok = RenderProxyLayeredFrame(bmp, out nx, out ny, out nw, out nh, out vx, out vy);
                    sw.Stop();
                    if (ok) okFrames++;
                    double ms = sw.Elapsed.TotalMilliseconds;
                    sumMs += ms;
                    if (ms > maxMs) maxMs = ms;
                    double drift = Math.Max(Math.Abs((nx + nw * 0.5) - s_proxyCx), Math.Abs((ny + nh * 0.5) - s_proxyCy));
                    if (drift > maxDrift) maxDrift = drift;
                }
                ShutdownPinProxy();
                return string.Format(
                    CultureInfo.InvariantCulture,
                    "{{\"ok\":{0},\"loadMs\":{1:0.00},\"okFrames\":{2},\"totalSteps\":{3},\"avgMs\":{4:0.00},\"maxMs\":{5:0.00},\"maxCenterDrift\":{6:0.00},\"finalScale\":{7:0.####},\"allocW\":{8},\"allocH\":{9}}}",
                    okFrames == totalSteps ? "true" : "false",
                    swLoad.Elapsed.TotalMilliseconds, okFrames, totalSteps, sumMs / totalSteps, maxMs, maxDrift, s_proxyScale, s_proxyAllocW, s_proxyAllocH
                );
            }, "{\"ok\":false,\"error\":\"timeout\"}", 5000);
            Console.WriteLine(resJson);
            return;
        }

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
            } else if (line.StartsWith("pinproxy_load_nr|")) {
                var parts = line.Split(new char[] { '|' }, 3);
                long pHwnd;
                if (parts.Length >= 3 && long.TryParse(parts[1], NumberStyles.Integer, CultureInfo.InvariantCulture, out pHwnd)) {
                    PreloadProxyBitmapAsync(pHwnd, parts[2]);
                }
            } else if (line.StartsWith("pinproxy_wheel_nr|")) {
                // pinproxy_wheel_nr|hwnd|dir|baseW|baseH|curScale|rot|flipX|flipY|opacity|dpr|borderHex|isDark|exactW|exactH|isLong|scrollRatio|filePath
                var parts = line.Split(new char[] { '|' }, 18);
                long pHwnd;
                int dir, rot, fx, fy, exW, exH;
                double bw, bh, sc, op, dpr, sr;
                if (parts.Length >= 18 &&
                    long.TryParse(parts[1], NumberStyles.Integer, CultureInfo.InvariantCulture, out pHwnd) &&
                    int.TryParse(parts[2], NumberStyles.Integer, CultureInfo.InvariantCulture, out dir) &&
                    double.TryParse(parts[3], NumberStyles.Float, CultureInfo.InvariantCulture, out bw) &&
                    double.TryParse(parts[4], NumberStyles.Float, CultureInfo.InvariantCulture, out bh) &&
                    double.TryParse(parts[5], NumberStyles.Float, CultureInfo.InvariantCulture, out sc) &&
                    int.TryParse(parts[6], NumberStyles.Integer, CultureInfo.InvariantCulture, out rot) &&
                    int.TryParse(parts[7], NumberStyles.Integer, CultureInfo.InvariantCulture, out fx) &&
                    int.TryParse(parts[8], NumberStyles.Integer, CultureInfo.InvariantCulture, out fy) &&
                    double.TryParse(parts[9], NumberStyles.Float, CultureInfo.InvariantCulture, out op) &&
                    double.TryParse(parts[10], NumberStyles.Float, CultureInfo.InvariantCulture, out dpr) &&
                    int.TryParse(parts[13], NumberStyles.Integer, CultureInfo.InvariantCulture, out exW) &&
                    int.TryParse(parts[14], NumberStyles.Integer, CultureInfo.InvariantCulture, out exH) &&
                    double.TryParse(parts[16], NumberStyles.Float, CultureInfo.InvariantCulture, out sr)) {
                    HandleProxyWheelCommand(pHwnd, parts[17], dir, bw, bh, sc, rot, fx, fy, op, dpr, parts[11], parts[12] == "1", exW, exH, parts[15] == "1", sr);
                }
            } else if (line.StartsWith("pinproxy_prep|")) {
                var parts = line.Split('|');
                long pHwnd, seq;
                int w, h;
                if (parts.Length >= 5 &&
                    long.TryParse(parts[1], NumberStyles.Integer, CultureInfo.InvariantCulture, out pHwnd) &&
                    long.TryParse(parts[2], NumberStyles.Integer, CultureInfo.InvariantCulture, out seq) &&
                    int.TryParse(parts[3], NumberStyles.Integer, CultureInfo.InvariantCulture, out w) &&
                    int.TryParse(parts[4], NumberStyles.Integer, CultureInfo.InvariantCulture, out h)) {
                    Console.WriteLine(HandleProxyPrepCommand(pHwnd, seq, w, h));
                } else {
                    Console.WriteLine("{\"ok\":false}");
                }
                Console.Out.Flush();
            } else if (line.StartsWith("pinproxy_commit_nr|")) {
                var parts = line.Split('|');
                long pHwnd, seq;
                int x, y;
                if (parts.Length >= 5 &&
                    long.TryParse(parts[1], NumberStyles.Integer, CultureInfo.InvariantCulture, out pHwnd) &&
                    long.TryParse(parts[2], NumberStyles.Integer, CultureInfo.InvariantCulture, out seq) &&
                    int.TryParse(parts[3], NumberStyles.Integer, CultureInfo.InvariantCulture, out x) &&
                    int.TryParse(parts[4], NumberStyles.Integer, CultureInfo.InvariantCulture, out y)) {
                    HandleProxyCommitCommand(pHwnd, seq, x, y);
                }
            } else if (line.StartsWith("pinproxy_cancel|")) {
                var parts = line.Split('|');
                long pHwnd;
                if (parts.Length >= 4 && long.TryParse(parts[1], NumberStyles.Integer, CultureInfo.InvariantCulture, out pHwnd)) {
                    Console.WriteLine(HandleProxyCancelCommand(pHwnd, parts[2] == "1", parts[3] == "1"));
                } else {
                    Console.WriteLine("{\"ok\":true}");
                }
                Console.Out.Flush();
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
        ShutdownPinProxy();

        ClearAllHoleRegionsSafe();
        foreach (var kv in s_slots) kv.Value.Dispose();
        foreach (var kv in s_rectSlots) kv.Value.Dispose();
    }
}
