using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;

internal static class Program
{
    private delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);

    [StructLayout(LayoutKind.Sequential)]
    private struct FLASHWINFO
    {
        public uint cbSize;
        public IntPtr hwnd;
        public uint dwFlags;
        public uint uCount;
        public uint dwTimeout;
    }

    private const uint FLASHW_STOP = 0;
    private const uint FLASHW_ALL = 3;
    private const uint FLASHW_TIMERNOFG = 12;

    [DllImport("user32.dll")]
    private static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);

    [DllImport("user32.dll")]
    private static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);

    [DllImport("user32.dll")]
    private static extern bool IsWindowVisible(IntPtr hWnd);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern int GetWindowTextLength(IntPtr hWnd);

    [DllImport("user32.dll")]
    private static extern bool FlashWindowEx(ref FLASHWINFO pwfi);

    private static int Main(string[] args)
    {
        try
        {
            if (args.Length != 3 || args[1] != "--pid") return 64;

            bool stop = args[0] == "stop";
            if (args[0] != "flash" && !stop) return 64;

            int pid;
            if (!int.TryParse(args[2], out pid) || pid <= 0) return 64;

            List<IntPtr> windows = new List<IntPtr>();
            EnumWindows(delegate(IntPtr hWnd, IntPtr lParam)
            {
                uint windowPid;
                GetWindowThreadProcessId(hWnd, out windowPid);
                if (windowPid == (uint)pid && IsWindowVisible(hWnd) && GetWindowTextLength(hWnd) > 0)
                {
                    windows.Add(hWnd);
                }
                return true;
            }, IntPtr.Zero);

            if (windows.Count == 0) return stop ? 0 : 2;

            uint flags = stop ? FLASHW_STOP : (FLASHW_ALL | FLASHW_TIMERNOFG);
            foreach (IntPtr hWnd in windows)
            {
                FLASHWINFO info = new FLASHWINFO();
                info.cbSize = (uint)Marshal.SizeOf(typeof(FLASHWINFO));
                info.hwnd = hWnd;
                info.dwFlags = flags;
                info.uCount = 0;
                info.dwTimeout = 0;
                FlashWindowEx(ref info);
            }

            return 0;
        }
        catch
        {
            return 1;
        }
    }
}
