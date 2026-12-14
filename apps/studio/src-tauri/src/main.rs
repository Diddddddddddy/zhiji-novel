#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

#[cfg(target_os = "windows")]
fn maybe_forward_to_interactive_desktop() {
    use std::ffi::OsStr;
    use std::os::windows::ffi::OsStrExt;

    if std::env::var_os("NARRATIVE_DESKTOP_FORWARDED").is_some() {
        return;
    }

    #[link(name = "user32")]
    extern "system" {
        fn GetThreadDesktop(dwThreadId: u32) -> isize;
        fn GetUserObjectInformationW(
            hObj: isize,
            nIndex: i32,
            pvInfo: *mut u16,
            nLength: u32,
            lpnLengthNeeded: *mut u32,
        ) -> i32;
    }

    #[link(name = "kernel32")]
    extern "system" {
        fn GetCurrentThreadId() -> u32;
        fn GetCommandLineW() -> *const u16;
        fn CreateProcessW(
            lpApplicationName: *const u16,
            lpCommandLine: *mut u16,
            lpProcessAttributes: *mut std::ffi::c_void,
            lpThreadAttributes: *mut std::ffi::c_void,
            bInheritHandles: i32,
            dwCreationFlags: u32,
            lpEnvironment: *mut std::ffi::c_void,
            lpCurrentDirectory: *const u16,
            lpStartupInfo: *const STARTUPINFOW,
            lpProcessInformation: *mut PROCESS_INFORMATION,
        ) -> i32;
        fn WaitForSingleObject(hHandle: isize, dwMilliseconds: u32) -> u32;
        fn GetExitCodeProcess(hProcess: isize, lpExitCode: *mut u32) -> i32;
        fn CloseHandle(hObject: isize) -> i32;
        fn GetStdHandle(nStdHandle: i32) -> isize;
    }

    #[repr(C)]
    #[allow(non_snake_case)]
    struct STARTUPINFOW {
        cb: u32,
        lpReserved: *mut u16,
        lpDesktop: *mut u16,
        lpTitle: *mut u16,
        dwX: u32,
        dwY: u32,
        dwXSize: u32,
        dwYSize: u32,
        dwXCountChars: u32,
        dwYCountChars: u32,
        dwFillAttribute: u32,
        dwFlags: u32,
        wShowWindow: u16,
        cbReserved2: u16,
        lpReserved2: *mut u8,
        hStdInput: isize,
        hStdOutput: isize,
        hStdError: isize,
    }

    #[repr(C)]
    #[allow(non_snake_case)]
    struct PROCESS_INFORMATION {
        hProcess: isize,
        hThread: isize,
        dwProcessId: u32,
        dwThreadId: u32,
    }

    unsafe {
        let tid = GetCurrentThreadId();
        let h_desk = GetThreadDesktop(tid);
        if h_desk != 0 {
            let mut buf = [0u16; 256];
            let mut needed = 0u32;
            if GetUserObjectInformationW(h_desk, 2, buf.as_mut_ptr(), 512, &mut needed) != 0 {
                let len = buf.iter().position(|&c| c == 0).unwrap_or(buf.len());
                let name = String::from_utf16_lossy(&buf[..len]);
                if name.eq_ignore_ascii_case("Default") {
                    return;
                }

                let mut target_desktop: Vec<u16> = OsStr::new("WinSta0\\Default")
                    .encode_wide()
                    .chain(Some(0))
                    .collect();

                let mut cmd_line: Vec<u16> = {
                    let ptr = GetCommandLineW();
                    let mut i = 0;
                    let mut v = Vec::new();
                    while *ptr.add(i) != 0 {
                        v.push(*ptr.add(i));
                        i += 1;
                    }
                    v.push(0);
                    v
                };

                let mut si: STARTUPINFOW = std::mem::zeroed();
                si.cb = std::mem::size_of::<STARTUPINFOW>() as u32;
                si.lpDesktop = target_desktop.as_mut_ptr();
                si.dwFlags = 0x00000100; // STARTF_USESTDHANDLES
                si.hStdInput = GetStdHandle(-10); // STD_INPUT_HANDLE
                si.hStdOutput = GetStdHandle(-11); // STD_OUTPUT_HANDLE
                si.hStdError = GetStdHandle(-12); // STD_ERROR_HANDLE

                let mut pi: PROCESS_INFORMATION = std::mem::zeroed();

                std::env::set_var("NARRATIVE_DESKTOP_FORWARDED", "1");

                let ok = CreateProcessW(
                    std::ptr::null(),
                    cmd_line.as_mut_ptr(),
                    std::ptr::null_mut(),
                    std::ptr::null_mut(),
                    1,
                    0,
                    std::ptr::null_mut(),
                    std::ptr::null(),
                    &si,
                    &mut pi,
                );

                if ok != 0 {
                    let _ = WaitForSingleObject(pi.hProcess, 0xFFFF_FFFF);
                    let mut exit_code = 0u32;
                    GetExitCodeProcess(pi.hProcess, &mut exit_code);
                    CloseHandle(pi.hProcess);
                    CloseHandle(pi.hThread);
                    std::process::exit(exit_code as i32);
                }
            }
        }
    }
}

fn main() {
    #[cfg(target_os = "windows")]
    maybe_forward_to_interactive_desktop();

    narrative_os_studio_desktop_lib::run();
}
